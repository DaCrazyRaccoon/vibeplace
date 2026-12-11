# Development

## Layout

| Folder | What | Stack |
|---|---|---|
| `web/` | The web app | React 19, Vite, TypeScript, Tailwind CSS, shadcn/ui, MapLibre GL |
| `server/` | The game server and API | Node.js 22, TypeScript, tinyhttp, Prisma, MariaDB |
| `installer/`, `*.sh`, `*.cmd` | Setup wizard and commands | Node.js (no packages), bash, PowerShell |
| `docker/`, `compose.yml` | The Docker stack | |

## The web app without a server

```sh
cd web
npm install
npm run dev
```

The development server uses a mock world in the browser: no server and no database. Mock
accounts, any password: `demo`, `moderator`, `admin`.

```sh
npm run check     # lint, type check and the tests
npm run build     # production build in web/dist
```

## The server

```sh
docker run -d --name vp-dev-db -p 127.0.0.1:3306:3306 \
  -e MARIADB_ROOT_PASSWORD=devpass -e MARIADB_DATABASE=vibeplace mariadb:11.4

cd server
npm install
cp .env.example .env     # set DATABASE_URL=mysql://root:devpass@127.0.0.1:3306/vibeplace and a JWT_SECRET
npx prisma migrate deploy
npm run dev              # http://localhost:3000
```

To see the web app on the dev server, build it and copy `web/dist` to `server/frontend`.

Tests need their own database (`TEST_DATABASE_URL`, default
`mysql://root:testpass@127.0.0.1:3308/openplace_test`). The test setup drops and recreates
that database, so never point it at real data.

```sh
npm test
npm run lint
```

The API is described in `server/protocol.md` and `server/protocol-spa-patch.md`.

## Database changes

Change `server/prisma/schema.prisma`, then `npx prisma migrate dev --name what_changed`. Commit
the new folder under `server/prisma/migrations`. `./vibeplace.sh update` applies migrations;
a plain restart never does.

## Try your changes in the real stack

```sh
./vibeplace.sh rebuild
```

## The installer

The setup wizard is `installer/wizard.mjs`. The parts that only compute (instance names,
ports, the text of the settings files) are in `installer/instances.mjs` and have tests:

```sh
node --test installer/test.mjs
```

One test renders `compose.yml` for three instances with `docker compose config` and checks
that they share no project, volume, network, port, image or secret. It starts nothing, and it
is skipped when Docker is not installed.

## Conventions

- UI texts live in `web/src/i18n/en.ts`. Labels are a few words; no long descriptions.
- No second control for something another control already does.
- New server behaviour comes with a test. Scripts that write are dry runs unless `--yes`.

## For maintainers

`web/` and `server/` are exported from the development repositories with
`tools/sync-from-dev.sh`; `tools/SOURCE` records the commits. The script refuses to run when a
private host name would end up in the result.
