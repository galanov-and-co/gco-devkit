package doorclient

import "time"

// SetJitter replaces the client's jitter, so a test fixes each wait.
func (c *Client) SetJitter(jitter func(time.Duration) time.Duration) {
	c.jitter = jitter
}

// FullJitter exposes the default jitter to tests.
var FullJitter = fullJitter
