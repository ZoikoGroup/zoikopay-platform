package vault

import "context"

// PostForTest exposes the signed request helper so integration tests can send raw bodies.
func (c *Client) PostForTest(ctx context.Context, sc Scope, path string, body any) (int, []byte, error) {
	return c.post(ctx, sc, path, body, 64<<10)
}
