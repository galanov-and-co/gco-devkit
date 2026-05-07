import type { ChildProcess } from 'child_process';
import { spawn } from 'child_process';
import { exec } from 'child_process';
import * as net from 'net';
import { promisify } from 'util';

import { PORTS, TIMEOUTS, DELAYS, VALIDATION } from './constants.js';

const execAsync = promisify(exec);

export interface ServerInfo {
  pid: number;
  port: number;
}

export class ServerManager {
  private serverProcess: ChildProcess | null = null;
  private serverInfo: ServerInfo | null = null;

  async isPortOpen(port: number): Promise<boolean> {
    if (!Number.isInteger(port) || port < VALIDATION.PORT_MIN || port > VALIDATION.PORT_MAX) {
      return false;
    }

    return new Promise<boolean>((resolve) => {
      const socket = new net.Socket();
      const timeout = TIMEOUTS.PORT_CHECK;

      socket.setTimeout(timeout);
      socket.on('connect', () => {
        socket.destroy();
        resolve(true);
      });

      socket.on('timeout', () => {
        socket.destroy();
        resolve(false);
      });

      socket.on('error', () => {
        resolve(false);
      });

      socket.connect(port, 'localhost');
    });
  }

  private async killProcessByName(name: string): Promise<void> {
    if (!name) {
      return;
    }

    const sanitizedName = name.replace(VALIDATION.PROCESS_NAME_PATTERN, '');
    if (!sanitizedName) {
      return;
    }

    try {
      if (process.platform === 'win32') {
        await execAsync(`taskkill /f /im "${sanitizedName}*"`);
      } else {
        await execAsync(`pkill -f "${sanitizedName}"`);
      }
      console.debug('Successfully killed processes:', sanitizedName);
    } catch (error) {
      // Process might not be running, which is fine
      console.debug(
        'No processes found to kill:',
        sanitizedName,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  async checkExistingServer(): Promise<ServerInfo | null> {
    const isRunning = await this.isPortOpen(PORTS.DEFAULT);

    if (isRunning) {
      console.log(`Server already running on port ${PORTS.DEFAULT}`);
      return { pid: -1, port: PORTS.DEFAULT }; // PID -1 indicates an external server
    }

    return null;
  }

  async startPreviewServer(): Promise<ServerInfo> {
    console.log('Starting preview server...');

    // Clean up any existing servers
    await this.killProcessByName('astro preview');
    await this.sleep(DELAYS.PORT_CHECK_INTERVAL);

    return new Promise((resolve, reject) => {
      const server = spawn('pnpm', ['run', 'preview', '--', '--port', String(PORTS.DEFAULT)], {
        stdio: ['ignore', 'pipe', 'pipe'],
        detached: false,
      });

      this.serverProcess = server;
      let resolved = false;
      let checkInterval: NodeJS.Timeout | null = null;

      // Capture server output for better error messages
      let serverOutput = '';
      let serverErrors = '';

      server.stdout?.on('data', (data: Buffer) => {
        const output = data.toString();
        serverOutput += output;
        // Only show output in debug mode to avoid noise
        if (process.env['DEBUG']) {
          console.debug('[astro preview]:', output.trim());
        }
      });

      server.stderr?.on('data', (data: Buffer) => {
        const error = data.toString();
        serverErrors += error;
        // Always show errors
        console.error('[astro preview error]:', error.trim());
      });

      const cleanup = () => {
        if (checkInterval) {
          clearInterval(checkInterval);
          checkInterval = null;
        }
        if (!server.killed) {
          server.kill('SIGTERM');
          // Force kill after timeout if still running
          setTimeout(() => {
            if (!server.killed) {
              server.kill('SIGKILL');
            }
          }, TIMEOUTS.FORCE_KILL_DELAY);
        }
      };

      const timeout = setTimeout(() => {
        if (!resolved) {
          resolved = true;
          cleanup();
          console.error(`Server startup timeout after ${TIMEOUTS.SERVER_STARTUP / 1000} seconds`);
          reject(
            new Error(`Server startup timeout after ${TIMEOUTS.SERVER_STARTUP / 1000} seconds`),
          );
        }
      }, TIMEOUTS.SERVER_STARTUP);

      // Handle server exit
      server.on('exit', (code) => {
        if (!resolved) {
          resolved = true;
          clearTimeout(timeout);
          if (checkInterval) clearInterval(checkInterval);

          // Build detailed error message
          const errorParts = [`Astro preview server failed to start (exit code: ${code})`];

          if (serverErrors) {
            errorParts.push('\n\nServer Error Output:');
            errorParts.push(serverErrors.trim());
          }

          if (serverErrors.includes('dist') || serverErrors.includes('Cannot find') || code === 1) {
            errorParts.push('\n\nCommon causes:');
            errorParts.push('  • The dist folder is missing - run "pnpm build" first');
            errorParts.push('  • In CI, ensure the build job runs and dist artifact is downloaded');
          }

          if (serverOutput && process.env['DEBUG']) {
            errorParts.push('\n\nServer Output (DEBUG):');
            errorParts.push(serverOutput.trim());
          }

          const message = errorParts.join('\n');
          console.error(message);
          reject(new Error(message));
        }
      });

      server.on('error', (error) => {
        if (!resolved) {
          resolved = true;
          clearTimeout(timeout);
          cleanup();
          console.error('Failed to start server:', error.message);
          reject(new Error(`Failed to start server: ${error.message}`));
        }
      });

      // Wait for the preview server to be ready on the default port.
      const checkServer = async () => {
        if (resolved) return;

        if (await this.isPortOpen(PORTS.DEFAULT)) {
          clearTimeout(timeout);
          if (checkInterval) clearInterval(checkInterval);
          if (!resolved) {
            resolved = true;
            this.serverInfo = { pid: server.pid!, port: PORTS.DEFAULT };
            console.log(
              'Preview server started successfully on port',
              PORTS.DEFAULT,
              'with pid',
              server.pid,
            );
            resolve(this.serverInfo);
          }
        }
      };

      // Start checking after the initial delay, then check every interval
      setTimeout(() => {
        if (!resolved) {
          checkInterval = setInterval(() => void checkServer(), DELAYS.PORT_CHECK_INTERVAL);
          void checkServer(); // Initial check
        }
      }, DELAYS.PORT_CHECK_START);
    });
  }

  async cleanup(): Promise<void> {
    if (this.serverProcess && !this.serverProcess.killed) {
      console.log('Cleaning up server process with pid', this.serverProcess.pid);

      try {
        // Try a graceful shutdown first
        this.serverProcess.kill('SIGTERM');
        await this.sleep(TIMEOUTS.SERVER_SHUTDOWN);

        // Check if the process is still running and force kill it if necessary
        if (!this.serverProcess.killed) {
          this.serverProcess.kill('SIGKILL');
          console.debug('Force killed server process');
        } else {
          console.debug('Server process terminated gracefully');
        }

        // Clean up any remaining astro preview processes
        await this.killProcessByName('astro preview');
      } catch (error) {
        console.warn(
          'Server cleanup warning:',
          error instanceof Error ? error.message : 'Unknown error',
        );
      }
    } else if (this.serverInfo && this.serverInfo.pid !== -1) {
      // Fallback for external servers or when serverProcess is not available
      console.log('Cleaning up external server process with pid', this.serverInfo.pid);
      try {
        process.kill(this.serverInfo.pid, 'SIGTERM');
        await this.sleep(TIMEOUTS.SERVER_SHUTDOWN);

        try {
          process.kill(this.serverInfo.pid, 0); // Check if a process exists
          process.kill(this.serverInfo.pid, 'SIGKILL'); // Force kill
        } catch {
          // Process already terminated
        }

        await this.killProcessByName('astro preview');
      } catch (error) {
        console.warn(
          'External server cleanup warning:',
          error instanceof Error ? error.message : 'Unknown error',
        );
      }
    }

    this.serverProcess = null;
    this.serverInfo = null;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
