// node --test tools/fake-sso/server.test.mjs: the fixture pilots the GUI walks sign in.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

let server, base;

before(async () => {
  server = spawn(process.execPath, [fileURLToPath(new URL('./server.mjs', import.meta.url))], { stdio: ['ignore', 'pipe', 'inherit'] });
  const [line] = await once(server.stdout, 'data');
  base = `http://127.0.0.1:${/^FAKE_SSO_READY (\d+)/.exec(String(line))[1]}`;
});
after(() => { server.kill('SIGTERM'); });

const control = (body) => fetch(`${base}/__control`, { method: 'POST', body: JSON.stringify(body) });

// The host's sign-in in short: authorize, the code at the token endpoint with its PKCE verifier, then the skills with the access token.
const signIn = async (id) => {
  assert.equal((await control({ next: id })).status, 200, `pilot ${id} is not known`);
  const verifier = `verifier-${id}`;
  const query = new URLSearchParams({ response_type: 'code', client_id: 'test', redirect_uri: 'http://localhost:1/callback', state: 's', scope: 'esi-skills.read_skills.v1',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
  const redirect = await fetch(`${base}/v2/oauth/authorize?${query}`, { redirect: 'manual' });
  const code = new URL(redirect.headers.get('location')).searchParams.get('code');
  const token = await (await fetch(`${base}/v2/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', client_id: 'test', code, code_verifier: verifier }) })).json();
  const claims = JSON.parse(Buffer.from(token.access_token.split('.')[1], 'base64url').toString('utf8'));
  const skills = await (await fetch(`${base}/characters/${id}/skills/`, { headers: { authorization: `Bearer ${token.access_token}` } })).json();
  return { claims, skills };
};

test('the fake signs in 22 fixture pilots, 90000201 to 90000222, each with its own name and skills', async () => {
  const names = [], owners = [];
  for (let id = 90000201; id <= 90000222; id++) {
    const { claims, skills } = await signIn(id);
    assert.equal(claims.sub, `CHARACTER:EVE:${id}`);
    assert.ok(skills.skills.length > 0, `pilot ${id} has no skills`);
    names.push(claims.name);
    owners.push(claims.owner);
  }
  assert.equal(new Set(names).size, 22);
  assert.equal(new Set(owners).size, 22);
});

test('a pilot past the fixtures is unknown', async () => {
  assert.equal((await control({ next: 90000223 })).status, 400);
});
