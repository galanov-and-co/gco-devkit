import { buildMain } from './build-main.ts';
import { writeClassTypes } from './class-types.ts';

const command = process.argv[2];
if (command === 'build-main') console.log(await buildMain(process.cwd()));
else if (command === 'class-types')
  console.log(`Class types written for ${writeClassTypes(process.cwd())} files`);
else {
  console.error(`Usage: ui-checks build-main   build main, to compare this branch with
       ui-checks class-types  write the types of all class names in src/**/*.module.css`);
  process.exitCode = 1;
}
