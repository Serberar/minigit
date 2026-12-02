import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { ForgejoApi } from '../../src/infrastructure/out/connectors/api/forgejo-api.ts';
import { GithubApi } from '../../src/infrastructure/out/connectors/api/github-api.ts';
import { GitlabApi } from '../../src/infrastructure/out/connectors/api/gitlab-api.ts';

// Servidor que imita la API de una plataforma: responde lo programado y apunta cada petición.
interface Seen {
  method: string;
  path: string;
  headers: IncomingMessage['headers'];
  body: any;
}
type Reply = [number, unknown, Record<string, string>?] | ((seen: Seen) => [number, unknown, Record<string, string>?]);

describe('clientes de las API de las plataformas', () => {
  let server: Server;
  let base: string;
  const seen: Seen[] = [];
  let routes: Record<string, Reply> = {};

  before(async () => {
    server = createServer((req, res) => {
      let text = '';
      req.on('data', (c) => (text += c));
      req.on('end', () => {
        const entry: Seen = { method: req.method ?? '', path: req.url ?? '', headers: req.headers, body: text ? JSON.parse(text) : null };
        seen.push(entry);
        const route = routes[`${entry.method} ${entry.path}`];
        const [status, body, extra] = typeof route === 'function' ? route(entry) : (route ?? [404, { message: 'Not Found' }]);
        if (status === 302) {
          res.writeHead(302, { Location: 'http://atacante.example/' });
          res.end();
          return;
        }
        res.writeHead(status, { 'Content-Type': 'application/json', ...(extra ?? {}) });
        res.end(JSON.stringify(body));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  after(() => new Promise((resolve) => server.close(resolve)));

  beforeEach(() => {
    seen.length = 0;
    routes = {};
  });

  const repo = { owner: null, name: 'nuevo', private: true, description: 'Mi proyecto' };

  describe('GitHub', () => {
    const api = () => new GithubApi({ base, token: 'gh-token' });

    it('crea el repositorio en la cuenta del token, con las cabeceras de la API', async () => {
      routes = { 'GET /user': [200, { login: 'yo' }], 'POST /user/repos': [201, { clone_url: 'https://github.com/yo/nuevo.git' }] };
      assert.deepEqual(await api().createRepository(repo), { remote: 'https://github.com/yo/nuevo.git', created: true });
      const post = seen[1]!;
      assert.equal(post.headers.authorization, 'Bearer gh-token');
      assert.equal(post.headers['x-github-api-version'], '2026-03-10');
      assert.equal(post.headers.accept, 'application/vnd.github+json');
      assert.deepEqual(post.body, { name: 'nuevo', private: true, description: 'Mi proyecto', auto_init: false });
    });

    it('en una organización, y si ya existe lo reutiliza', async () => {
      routes = {
        'GET /user': [200, { login: 'yo' }],
        'POST /orgs/mi-org/repos': [422, { message: 'Repository creation failed.', errors: [{ message: 'name already exists on this account' }] }],
        'GET /repos/mi-org/nuevo': [200, { clone_url: 'https://github.com/mi-org/nuevo.git' }],
      };
      assert.deepEqual(await api().createRepository({ ...repo, owner: 'mi-org' }), { remote: 'https://github.com/mi-org/nuevo.git', created: false });
    });

    it('un 422 que no es "ya existe" se informa tal cual', async () => {
      routes = { 'GET /user': [200, { login: 'yo' }], 'POST /user/repos': [422, { message: 'nombre no válido' }] };
      await assert.rejects(api().createRepository(repo), /GitHub respondió 422: "nombre no válido"/);
    });

    it('los errores no muestran el token y no se siguen redirecciones', async () => {
      routes = { 'GET /user': [401, { message: 'Bad credentials for gh-token' }] };
      await assert.rejects(api().createRepository(repo), (e: Error) => /GitHub respondió 401/.test(e.message) && !e.message.includes('gh-token'));
      routes = { 'GET /user': [302, null] };
      await assert.rejects(api().createRepository(repo), /GitHub no responde/);
      assert.equal(seen.length, 2, 'no fue al sitio de la redirección');
    });
  });

  describe('GitLab', () => {
    const api = () => new GitlabApi({ base, token: 'gl-token' });

    it('crea el proyecto (en un grupo, si se pide) con PRIVATE-TOKEN', async () => {
      routes = {
        'GET /user': [200, { username: 'yo' }],
        'GET /namespaces/mi-grupo%2Fsub': [200, { id: 5 }],
        'POST /projects': [201, { http_url_to_repo: 'https://gitlab.com/mi-grupo/sub/nuevo.git' }],
      };
      const created = await api().createRepository({ ...repo, owner: 'mi-grupo/sub' });
      assert.deepEqual(created, { remote: 'https://gitlab.com/mi-grupo/sub/nuevo.git', created: true });
      const post = seen.find((s) => s.method === 'POST')!;
      assert.equal(post.headers['private-token'], 'gl-token');
      assert.deepEqual(post.body, { name: 'nuevo', path: 'nuevo', description: 'Mi proyecto', visibility: 'private', namespace_id: 5 });
    });

    it('si el proyecto ya existe, lo reutiliza', async () => {
      routes = {
        'GET /user': [200, { username: 'yo' }],
        'POST /projects': [400, { message: { name: ['has already been taken'] } }],
        'GET /projects/yo%2Fnuevo': [200, { http_url_to_repo: 'https://gitlab.com/yo/nuevo.git' }],
      };
      assert.deepEqual(await api().createRepository(repo), { remote: 'https://gitlab.com/yo/nuevo.git', created: false });
    });

  });

  describe('Forgejo', () => {
    const api = () => new ForgejoApi({ base, token: 'fj-token' });

    it('crea el repositorio con "Authorization: token", y si ya existe (409) lo reutiliza', async () => {
      routes = { 'GET /user': [200, { login: 'yo' }], 'POST /user/repos': [201, { clone_url: 'https://codeberg.org/yo/nuevo.git' }] };
      assert.deepEqual(await api().createRepository(repo), { remote: 'https://codeberg.org/yo/nuevo.git', created: true });
      assert.equal(seen[1]!.headers.authorization, 'token fj-token');
      seen.length = 0;
      routes = {
        'GET /user': [200, { login: 'yo' }],
        'POST /orgs/equipo/repos': [409, { message: 'The repository with the same name already exists.' }],
        'GET /repos/equipo/nuevo': [200, { clone_url: 'https://codeberg.org/equipo/nuevo.git' }],
      };
      assert.deepEqual(await api().createRepository({ ...repo, owner: 'equipo' }), { remote: 'https://codeberg.org/equipo/nuevo.git', created: false });
    });

  });

  // Cuentas y listados de repositorios, con páginas.
  describe('cuentas y repositorios', () => {
    it('GitHub: la cuenta y todos los repositorios siguiendo la cabecera Link', async () => {
      routes = {
        'GET /user': [200, { login: 'yo', name: 'Yo Mismo' }],
        'GET /user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member': [
          200,
          [{ full_name: 'yo/a', name: 'a', owner: { login: 'yo' }, private: true, description: null, clone_url: 'https://github.com/yo/a.git', html_url: 'https://github.com/yo/a', updated_at: '2026-01-02T00:00:00Z', default_branch: 'main', archived: false }],
          { Link: `<${base}/user/repos?page=2>; rel="next", <${base}/user/repos?page=2>; rel="last"` },
        ],
        'GET /user/repos?page=2': [200, [{ full_name: 'org/b', name: 'b', owner: { login: 'org' }, private: false, description: 'B', clone_url: 'https://github.com/org/b.git', html_url: 'https://github.com/org/b', updated_at: '2026-01-01T00:00:00Z', default_branch: 'master', archived: true }]],
      };
      const gh = new GithubApi({ base, token: 'gh-token' });
      assert.deepEqual(await gh.account(), { login: 'yo', name: 'Yo Mismo' });
      const repos = await gh.listRepositories(100);
      assert.deepEqual(repos.map((r) => [r.fullName, r.owner, r.private, r.remote, r.archived]), [
        ['yo/a', 'yo', true, 'https://github.com/yo/a.git', false],
        ['org/b', 'org', false, 'https://github.com/org/b.git', true],
      ]);
      assert.equal(seen.filter((x) => x.path.startsWith('/user/repos')).every((x) => x.headers.authorization === 'Bearer gh-token'), true);
    });

    it('no sigue una página siguiente de otro sitio (el token no sale de la API)', async () => {
      routes = {
        'GET /user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member': [200, [], { Link: '<http://atacante.example/robar?page=2>; rel="next"' }],
      };
      assert.deepEqual(await new GithubApi({ base, token: 'gh-token' }).listRepositories(100), []);
      assert.equal(seen.length, 1);
    });

    it('respeta el límite aunque haya más páginas', async () => {
      const page = Array.from({ length: 3 }, (_, i) => ({ full_name: `yo/r${i}`, name: `r${i}`, owner: { login: 'yo' }, clone_url: `https://github.com/yo/r${i}.git` }));
      routes = {
        'GET /user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member': [200, page, { Link: `<${base}/user/repos?page=2>; rel="next"` }],
        'GET /user/repos?page=2': [200, page, { Link: `<${base}/user/repos?page=3>; rel="next"` }],
      };
      assert.equal((await new GithubApi({ base, token: 'gh-token' }).listRepositories(2)).length, 2);
      assert.equal(seen.length, 1, 'no pide más páginas de las necesarias');
    });

    it('GitLab: la cuenta y los proyectos de los que es miembro, con x-next-page', async () => {
      routes = {
        'GET /user': [200, { username: 'yo', name: 'Yo' }],
        'GET /projects?membership=true&order_by=last_activity_at&sort=desc&per_page=100': [
          200,
          [{ path_with_namespace: 'grupo/sub/p', path: 'p', namespace: { full_path: 'grupo/sub' }, visibility: 'internal', description: '', http_url_to_repo: 'https://gitlab.com/grupo/sub/p.git', web_url: 'https://gitlab.com/grupo/sub/p', last_activity_at: '2026-01-01T00:00:00Z', default_branch: 'main', archived: false }],
          { 'x-next-page': '2' },
        ],
        'GET /projects?membership=true&order_by=last_activity_at&sort=desc&per_page=100&page=2': [200, [{ path_with_namespace: 'yo/q', path: 'q', namespace: { full_path: 'yo' }, visibility: 'public', http_url_to_repo: 'https://gitlab.com/yo/q.git' }], { 'x-next-page': '' }],
      };
      const gl = new GitlabApi({ base, token: 'gl-token' });
      assert.deepEqual(await gl.account(), { login: 'yo', name: 'Yo' });
      const repos = await gl.listRepositories(100);
      assert.deepEqual(repos.map((r) => [r.fullName, r.owner, r.private]), [
        ['grupo/sub/p', 'grupo/sub', true],
        ['yo/q', 'yo', false],
      ]);
      assert.equal(seen[1]!.headers['private-token'], 'gl-token');
    });

    it('Forgejo: la cuenta y los repositorios en páginas de 50', async () => {
      routes = {
        'GET /user': [200, { login: 'yo', full_name: '' }],
        'GET /user/repos?limit=50': [200, [{ full_name: 'yo/f', name: 'f', owner: { login: 'yo' }, private: true, clone_url: 'https://codeberg.org/yo/f.git', html_url: 'https://codeberg.org/yo/f' }]],
      };
      const fj = new ForgejoApi({ base, token: 'fj-token' });
      assert.deepEqual(await fj.account(), { login: 'yo', name: 'yo' }, 'sin nombre, el usuario');
      assert.deepEqual((await fj.listRepositories(100)).map((r) => r.remote), ['https://codeberg.org/yo/f.git']);
      assert.equal(seen[1]!.headers.authorization, 'token fj-token');
    });
  });

  // Ajustes de un repositorio.
  describe('ajustes de un repositorio', () => {
    const ghRepo = (extra: Record<string, unknown> = {}) => ({ name: 'r', full_name: 'yo/r', private: true, description: 'd', archived: false, default_branch: 'main', html_url: 'https://github.com/yo/r', clone_url: 'https://github.com/yo/r.git', ...extra });

    it('GitHub: desarchiva primero, cambia lo pedido y archiva al final; al renombrar sigue con el nombre nuevo', async () => {
      routes = {
        // Como la API real: al renombrar devuelve el nombre completo nuevo.
        'PATCH /repos/yo/r': (s) => [200, ghRepo({ ...s.body, ...(s.body.name ? { full_name: `yo/${s.body.name}`, clone_url: `https://github.com/yo/${s.body.name}.git` } : {}) })],
        'PATCH /repos/yo/nuevo': (s) => [200, ghRepo({ name: 'nuevo', full_name: 'yo/nuevo', clone_url: 'https://github.com/yo/nuevo.git', ...s.body })],
      };
      const gh = new GithubApi({ base, token: 'gh-token' });
      const unarchive = await gh.updateRepository('https://github.com/yo/r.git', { archived: false, description: 'x' });
      assert.deepEqual(seen.map((x) => [x.method, x.path, x.body]), [
        ['PATCH', '/repos/yo/r', { archived: false }],
        ['PATCH', '/repos/yo/r', { description: 'x' }],
      ]);
      assert.equal(unarchive.description, 'x');
      seen.length = 0;
      const renamed = await gh.updateRepository('https://github.com/yo/r.git', { name: 'nuevo', private: false, defaultBranch: 'dev', archived: true });
      assert.deepEqual(seen.map((x) => [x.path, x.body]), [
        ['/repos/yo/r', { name: 'nuevo', private: false, default_branch: 'dev' }],
        ['/repos/yo/nuevo', { archived: true }],
      ]);
      assert.equal(renamed.remote, 'https://github.com/yo/nuevo.git');
    });

    it('GitLab: visibilidad, nombre y ruta con PUT; archivar con su propia ruta', async () => {
      const project = (extra: Record<string, unknown> = {}) => ({ path: 'p', path_with_namespace: 'g/p', visibility: 'private', description: '', archived: false, default_branch: 'main', web_url: 'https://gitlab.com/g/p', http_url_to_repo: 'https://gitlab.com/g/p.git', ...extra });
      routes = {
        'PUT /projects/g%2Fp': (s) => [200, project({ path: s.body.path, path_with_namespace: `g/${s.body.path}`, visibility: s.body.visibility, http_url_to_repo: `https://gitlab.com/g/${s.body.path}.git` })],
        'POST /projects/g%2Fq/archive': [201, project({ path: 'q', path_with_namespace: 'g/q', archived: true, http_url_to_repo: 'https://gitlab.com/g/q.git' })],
        'GET /projects/g%2Fp': [200, project()],
      };
      const gl = new GitlabApi({ base, token: 'gl-token' });
      const s = await gl.updateRepository('https://gitlab.com/g/p.git', { name: 'q', private: false, archived: true });
      assert.deepEqual(seen.map((x) => [x.method, x.path, x.body]), [
        ['PUT', '/projects/g%2Fp', { name: 'q', path: 'q', visibility: 'public' }],
        ['POST', '/projects/g%2Fq/archive', null],
      ]);
      assert.deepEqual([s.archived, s.remote], [true, 'https://gitlab.com/g/q.git']);
      assert.equal((await gl.repositorySettings('https://gitlab.com/g/p.git')).private, true);
    });

    it('Forgejo: PATCH /repos/{owner}/{repo} con los mismos campos', async () => {
      routes = { 'PATCH /repos/yo/r': (s) => [200, ghRepo({ html_url: 'https://codeberg.org/yo/r', clone_url: 'https://codeberg.org/yo/r.git', ...s.body })] };
      const s = await new ForgejoApi({ base, token: 'fj-token' }).updateRepository('https://codeberg.org/yo/r.git', { defaultBranch: 'dev' });
      assert.deepEqual(seen[0]!.body, { default_branch: 'dev' });
      assert.equal(seen[0]!.headers.authorization, 'token fj-token');
      assert.equal(s.defaultBranch, 'dev');
    });
  });

  // Los permisos del token.
  describe('permisos del token', () => {
    it('GitHub: los lee de X-OAuth-Scopes; de grano fino (sin la cabecera) no se sabe', async () => {
      routes = { 'GET /user': [200, { login: 'yo' }, { 'X-OAuth-Scopes': 'repo, user' }] };
      const p = await new GithubApi({ base, token: 't' }).tokenPermissions();
      assert.deepEqual(p?.missing.map((m) => [m.name, m.feature]), [['workflow', null], ['delete_repo', 'delete']]);
      assert.match(p!.howToFix, /Tokens \(classic\).*"workflow" y "delete_repo".*Update token/);
      routes = { 'GET /user': [200, { login: 'yo' }, { 'X-OAuth-Scopes': 'repo, workflow, delete_repo' }] };
      assert.deepEqual(await new GithubApi({ base, token: 't' }).tokenPermissions(), { missing: [], howToFix: '' });
      routes = { 'GET /user': [200, { login: 'yo' }] };
      assert.equal(await new GithubApi({ base, token: 't' }).tokenPermissions(), null);
    });

    it('GitLab: los lee de /personal_access_tokens/self; si no responde, no se sabe', async () => {
      routes = { 'GET /personal_access_tokens/self': [200, { scopes: ['api', 'read_user'] }] };
      const p = await new GitlabApi({ base, token: 't' }).tokenPermissions();
      assert.deepEqual(p?.missing.map((m) => m.name), ['write_repository']);
      assert.match(p!.howToFix, /Crea uno nuevo.*Cambiar token/);
      routes = { 'GET /personal_access_tokens/self': [403, { message: '403 Forbidden' }] };
      assert.equal(await new GitlabApi({ base, token: 't' }).tokenPermissions(), null);
      assert.equal(await new ForgejoApi({ base, token: 't' }).tokenPermissions(), null);
    });
  });

  // Borrar el repositorio.
  describe('borrar', () => {
    it('cada plataforma con su DELETE; lo que ya no está (404) no es un error', async () => {
      routes = { 'DELETE /repos/yo/r': [204, null], 'DELETE /projects/g%2Fp': [202, { message: '202 Accepted' }] };
      assert.equal(await new GithubApi({ base, token: 't' }).deleteRepository('https://github.com/yo/r.git'), 'deleted');
      assert.equal(await new GitlabApi({ base, token: 't' }).deleteRepository('https://gitlab.com/g/p.git'), 'deleted');
      assert.equal(await new ForgejoApi({ base, token: 't' }).deleteRepository('https://codeberg.org/yo/r.git'), 'deleted');
      assert.equal(await new GithubApi({ base, token: 't' }).deleteRepository('https://github.com/yo/otro.git'), 'missing');
      assert.deepEqual(seen.map((x) => [x.method, x.path]), [
        ['DELETE', '/repos/yo/r'],
        ['DELETE', '/projects/g%2Fp'],
        ['DELETE', '/repos/yo/r'],
        ['DELETE', '/repos/yo/otro'],
      ]);
    });

    it('sin permiso para borrar, dice qué permiso falta', async () => {
      routes = { 'DELETE /repos/yo/r': [403, { message: 'Must have admin rights to Repository.' }], 'DELETE /projects/g%2Fp': [403, { message: '403 Forbidden' }] };
      await assert.rejects(new GithubApi({ base, token: 't' }).deleteRepository('https://github.com/yo/r.git'), /delete_repo/);
      await assert.rejects(new GitlabApi({ base, token: 't' }).deleteRepository('https://gitlab.com/g/p.git'), /Owner/);
    });

    it('GitLab no lista los proyectos que ya se han mandado borrar', async () => {
      const project = (path: string, extra: Record<string, unknown> = {}) => ({ path, path_with_namespace: `g/${path}`, namespace: { full_path: 'g' }, visibility: 'private', http_url_to_repo: `https://gitlab.com/g/${path}.git`, ...extra });
      routes = { 'GET /projects?membership=true&order_by=last_activity_at&sort=desc&per_page=100': [200, [project('vivo'), project('viejo-deletion_scheduled-1', { marked_for_deletion_on: '2026-12-01' })]] };
      assert.deepEqual((await new GitlabApi({ base, token: 't' }).listRepositories(100)).map((r) => r.name), ['vivo']);
    });
  });

  // Colaboradores.
  describe('colaboradores', () => {
    it('GitHub: lista directos e invitaciones; invitar distingue invitación (201) de acceso ya dado (204)', async () => {
      routes = {
        'GET /repos/yo/r/collaborators?affiliation=direct&per_page=100': [200, [{ login: 'ana', permissions: { admin: false, maintain: false, push: true, pull: true } }, { login: 'yo', permissions: { admin: true } }]],
        'GET /repos/yo/r/invitations?per_page=100': [200, [{ id: 7, invitee: { login: 'luis' }, permissions: 'read' }]],
        'PUT /repos/yo/r/collaborators/luis': [201, { id: 8 }],
        'PUT /repos/yo/r/collaborators/ana': [204, null],
        'DELETE /repos/yo/r/collaborators/ana': [204, null],
        'DELETE /repos/yo/r/invitations/7': [204, null],
      };
      const gh = new GithubApi({ base, token: 'gh-token' });
      const remote = 'https://github.com/yo/r.git';
      const c = await gh.collaborators(remote);
      assert.deepEqual(c.members.map((m) => [m.login, m.permission]), [['ana', 'write'], ['yo', 'admin']]);
      assert.deepEqual(c.invitations, [{ id: '7', login: 'luis', permission: 'read' }]);
      assert.equal(await gh.addCollaborator(remote, 'luis', 'read'), 'invited');
      assert.deepEqual(seen.at(-1)!.body, { permission: 'pull' });
      assert.equal(await gh.addCollaborator(remote, 'ana', 'write'), 'added');
      assert.deepEqual(seen.at(-1)!.body, { permission: 'push' });
      await gh.removeCollaborator(remote, 'ana');
      await gh.cancelInvitation(remote, '7');
      assert.deepEqual(seen.slice(-2).map((x) => [x.method, x.path]), [['DELETE', '/repos/yo/r/collaborators/ana'], ['DELETE', '/repos/yo/r/invitations/7']]);
    });

    it('GitLab: miembros con su nivel, alta por usuario y baja buscando su id', async () => {
      routes = {
        'GET /projects/g%2Fp/members?per_page=100': [200, [{ id: 5, username: 'ana', name: 'Ana', access_level: 30 }, { id: 6, username: 'jefa', name: 'Jefa', access_level: 50 }]],
        'POST /projects/g%2Fp/members': [201, { id: 9 }],
        'GET /projects/g%2Fp/members?query=ana': [200, [{ id: 5, username: 'ana' }]],
        'GET /projects/g%2Fp/members?query=nadie': [200, [{ id: 3, username: 'nadie-mas' }]],
        'DELETE /projects/g%2Fp/members/5': [204, null],
      };
      const gl = new GitlabApi({ base, token: 'gl-token' });
      const remote = 'https://gitlab.com/g/p.git';
      assert.deepEqual((await gl.collaborators(remote)).members.map((m) => [m.login, m.permission]), [['ana', 'write'], ['jefa', 'admin']]);
      assert.equal(await gl.addCollaborator(remote, 'luis', 'admin'), 'added');
      assert.deepEqual(seen.at(-1)!.body, { username: 'luis', access_level: 40 });
      await gl.removeCollaborator(remote, 'ana');
      assert.equal(seen.at(-1)!.path, '/projects/g%2Fp/members/5');
      await assert.rejects(gl.removeCollaborator(remote, 'nadie'), /no es miembro/);
    });

    it('Forgejo: acceso directo con PUT y el permiso tal cual', async () => {
      routes = {
        'GET /repos/yo/r/collaborators?limit=50': [200, [{ login: 'ana', full_name: 'Ana' }]],
        'PUT /repos/yo/r/collaborators/luis': [204, null],
      };
      const fj = new ForgejoApi({ base, token: 'fj-token' });
      const remote = 'https://codeberg.org/yo/r.git';
      assert.deepEqual((await fj.collaborators(remote)).members, [{ login: 'ana', name: 'Ana', permission: null }]);
      assert.equal(await fj.addCollaborator(remote, 'luis', 'write'), 'added');
      assert.deepEqual(seen.at(-1)!.body, { permission: 'write' });
    });
  });

  // Issues y pull requests.
  describe('issues y pull requests', () => {
    it('GitHub: quita las pull requests del listado de issues; cerrar como completada; fusionadas', async () => {
      routes = {
        'GET /repos/yo/r/issues?state=open&sort=updated&per_page=100': [200, [{ number: 1, title: 'Fallo', user: { login: 'ana' }, state: 'open', comments: 2, labels: [{ name: 'bug' }], html_url: 'https://github.com/yo/r/issues/1' }, { number: 2, title: 'PR', pull_request: {}, state: 'open' }]],
        'POST /repos/yo/r/issues': (s) => [201, { number: 3, title: s.body.title, user: { login: 'yo' }, state: 'open' }],
        'PATCH /repos/yo/r/issues/1': [200, {}],
        'GET /repos/yo/r/pulls?state=closed&sort=updated&direction=desc&per_page=100': [200, [{ number: 4, title: 'Fusionada', user: { login: 'ana' }, state: 'closed', merged_at: '2026-01-01T00:00:00Z', head: { ref: 'tema' }, base: { ref: 'main' } }, { number: 5, title: 'Cerrada', state: 'closed', merged_at: null }]],
      };
      const gh = new GithubApi({ base, token: 'gh-token' });
      const remote = 'https://github.com/yo/r.git';
      const issues = await gh.issues(remote, 'open', 50);
      assert.deepEqual(issues.map((i) => [i.number, i.title, i.labels, i.comments]), [[1, 'Fallo', ['bug'], 2]]);
      assert.equal((await gh.createIssue(remote, { title: 'Nueva', body: '' })).number, 3);
      assert.deepEqual(seen.at(-1)!.body, { title: 'Nueva' }, 'sin cuerpo vacío');
      await gh.setIssueState(remote, 1, 'closed');
      assert.deepEqual(seen.at(-1)!.body, { state: 'closed', state_reason: 'completed' });
      assert.deepEqual((await gh.pullRequests(remote, 'closed', 50)).map((p) => [p.number, p.state, p.source, p.target]), [[4, 'merged', 'tema', 'main'], [5, 'closed', '', '']]);
    });

    it('GitLab: "opened", iid, state_event y merge requests cerradas sin las abiertas', async () => {
      routes = {
        'GET /projects/g%2Fp/issues?state=opened&order_by=updated_at&per_page=100': [200, [{ iid: 7, title: 'I', author: { username: 'ana' }, state: 'opened', user_notes_count: 1, labels: ['x'], web_url: 'https://gitlab.com/g/p/-/issues/7' }]],
        'POST /projects/g%2Fp/issues': (s) => [201, { iid: 8, title: s.body.title, state: 'opened' }],
        'PUT /projects/g%2Fp/issues/7': [200, {}],
        'GET /projects/g%2Fp/merge_requests?state=all&order_by=updated_at&per_page=100': [200, [{ iid: 1, state: 'opened' }, { iid: 2, state: 'merged', source_branch: 'a', target_branch: 'b' }, { iid: 3, state: 'closed' }]],
      };
      const gl = new GitlabApi({ base, token: 'gl-token' });
      const remote = 'https://gitlab.com/g/p.git';
      assert.deepEqual((await gl.issues(remote, 'open', 50)).map((i) => [i.number, i.state, i.comments]), [[7, 'open', 1]]);
      await gl.createIssue(remote, { title: 'T', body: 'D' });
      assert.deepEqual(seen.at(-1)!.body, { title: 'T', description: 'D' });
      await gl.setIssueState(remote, 7, 'open');
      assert.deepEqual(seen.at(-1)!.body, { state_event: 'reopen' });
      assert.deepEqual((await gl.pullRequests(remote, 'closed', 50)).map((p) => [p.number, p.state]), [[2, 'merged'], [3, 'closed']]);
    });

    it('Forgejo: solo issues (type=issues) y pull requests fusionadas', async () => {
      routes = {
        'GET /repos/yo/r/issues?state=closed&type=issues&limit=50': [200, [{ number: 1, title: 'Vieja', state: 'closed', user: { login: 'a' } }]],
        'GET /repos/yo/r/pulls?state=open&limit=50': [200, [{ number: 2, title: 'Abierta', state: 'open', merged: false, head: { ref: 'x' }, base: { ref: 'main' } }, null]],
        'PATCH /repos/yo/r/issues/1': [201, {}],
      };
      const fj = new ForgejoApi({ base, token: 'fj-token' });
      const remote = 'https://codeberg.org/yo/r.git';
      assert.deepEqual((await fj.issues(remote, 'closed', 50)).map((i) => i.title), ['Vieja']);
      assert.deepEqual((await fj.pullRequests(remote, 'open', 50)).map((p) => [p.number, p.state]), [[2, 'open']], 'sin los nulos');
      await fj.setIssueState(remote, 1, 'open');
      assert.deepEqual(seen.at(-1)!.body, { state: 'open' });
    });
  });
});
