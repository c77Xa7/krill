// The throwaway owner that scripts/e2e_server.py creates.
export const login = async (api) => (await (await fetch(`${api}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'owner', password: 'e2e-test-password' }) })).json()).token
