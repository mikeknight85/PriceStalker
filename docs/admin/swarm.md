# Docker Swarm Deployment

`deploy/swarm-stack.yml` runs PriceStalker on Docker Swarm behind Traefik. The
file has no values of a particular server. You supply yours as environment
variables, listed and explained in
[`deploy/.env.example`](../../deploy/.env.example).

## Settings

These are required. If one is missing, the deploy stops and names it.

| Variable | What it is |
|:---|:---|
| `PRICESTALKER_DOMAIN` | Host name users open, without `https://` |
| `ENABLE_SSO` | `true` or `false`; makes [single sign-on](authentication.md) available |
| `POSTGRES_NODE` | Host name of the node that holds the database volume |
| `POSTGRES_PASSWORD_SECRET` | Name of the Docker secret with the database password |
| `JWT_SECRET_NAME` | Name of the Docker secret with the session signing key |
| `TRAEFIK_NETWORK` | Name of the external overlay network Traefik uses |
| `TRAEFIK_ENTRYPOINT` | Name of Traefik's HTTPS entry point |
| `TRAEFIK_CERTRESOLVER` | Name of Traefik's certificate resolver |

`PRICESTALKER_TAG` (default `stable`), `TZ` (default `UTC`) and the `SCRAPER_*`
variables are optional.

## Before the first deploy

Traefik must already run on the swarm, on an overlay network. Create the two
secrets on a manager node, with names of your choice:

```bash
openssl rand -hex 32 | tr -d '\n' | docker secret create example_db_password -
openssl rand -base64 48 | tr -d '\n' | docker secret create example_jwt_key -
```

The database password becomes part of a connection URL, so use only letters and
digits. For an existing stack, skip this and keep the secrets it uses.

## Updating a stack you already run

Use the values the running stack has now. These commands show them:

```bash
docker service ps pricestalker_postgres --filter desired-state=running
docker service inspect pricestalker_postgres pricestalker_backend \
  --format '{{json .Spec.TaskTemplate.ContainerSpec}}'
docker service inspect pricestalker_frontend --format '{{json .Spec.Labels}}'
docker service inspect pricestalker_frontend --format '{{.Spec.TaskTemplate.ContainerSpec.Image}}'
```

- A wrong `POSTGRES_NODE` starts PostgreSQL with an empty database on another
  node. The old data stays on the old node.
- If the image tag is not `stable`, set `PRICESTALKER_TAG` to it. Otherwise the
  deploy changes the version, and database migrations cannot be undone.
- Take a [database backup](#back-up-update-and-go-back) first.

### Check the database before you deploy the file

> **Warning:** `deploy/swarm-stack.yml` runs `postgres:16-alpine` and mounts the
> volume `postgres` at `/var/lib/postgresql/data`. If your database already runs a
> newer major version, or uses another volume or mount path, do not deploy the
> file unchanged. PostgreSQL 16 cannot read newer data: the database fails to
> start, or comes up old or empty. PriceStalker then looks like a new install.

Show what runs now and compare it with the `postgres` service in the file:

```bash
docker service inspect pricestalker_postgres --format \
  '{{.Spec.TaskTemplate.ContainerSpec.Image}} {{json .Spec.TaskTemplate.ContainerSpec.Mounts}}'
docker exec $(docker ps -q -f name=pricestalker_postgres) \
  psql -U postgres -d priceghost -c 'SHOW server_version' -c 'SELECT count(*) FROM products'
```

The major version, the volume name and the mount path must all match. If one
differs, keep your own stack file, or update only the images as described next.

## Back up, update and go back

These commands update the images of a running stack without `docker stack deploy`.
They leave the database service alone, whatever version it runs. Run them in
`bash`, on the node that runs PostgreSQL. It must be a manager node.

Stop the backend first. The database then cannot change after the backup, and the
old and the new backend never run together. If they do, products are checked twice
and alerts can be sent twice.

```bash
set -o pipefail
docker service inspect pricestalker_backend pricestalker_frontend pricestalker_scraper \
  --format '{{.Spec.Name}} {{.Spec.TaskTemplate.ContainerSpec.Image}}' | tee images-before.txt

docker service scale pricestalker_backend=0
docker exec $(docker ps -q -f name=pricestalker_postgres) \
  pg_dump -U postgres --no-owner --no-privileges priceghost | gzip > backup.sql.gz
gunzip -c backup.sql.gz | tail -5 | grep 'database dump complete'
```

Go on only if the last command printed a line. Replace `VERSION` with the release,
without a leading `v`:

```bash
TAG=VERSION
docker service update --with-registry-auth --replicas 1 \
  --image ghcr.io/mikeknight85/pricestalker-backend:$TAG pricestalker_backend
docker service update --with-registry-auth \
  --image ghcr.io/mikeknight85/pricestalker-frontend:$TAG pricestalker_frontend
docker service update --with-registry-auth \
  --image ghcr.io/mikeknight85/pricestalker-scraper:$TAG pricestalker_scraper
docker service logs --since 5m pricestalker_backend 2>&1 | grep -E 'Migrations|Running on port'
```

To go back, restore the backup and start the old images. **This replaces the whole
database**, so everything recorded since the backup is lost:

```bash
docker service scale pricestalker_backend=0
PG=$(docker ps -q -f name=pricestalker_postgres)
docker exec $PG psql -v ON_ERROR_STOP=1 -U postgres -d postgres \
  -c 'DROP DATABASE priceghost WITH (FORCE)' -c 'CREATE DATABASE priceghost'
gunzip -c backup.sql.gz | docker exec -i $PG \
  psql -q -v ON_ERROR_STOP=1 --single-transaction -U postgres -d priceghost > /dev/null
```

Then run the three `docker service update` commands again, with the images from
`images-before.txt`. Restore a backup into the same major version of PostgreSQL or
a newer one, not an older one.

## Deploy from the command line

`docker stack deploy` does not read `.env` files. Without the export step below,
it stops at the first required variable. Run this in the repository root on a
manager node:

```bash
cp deploy/.env.example deploy/.env    # first time only
$EDITOR deploy/.env
```

Check the result. This prints the finished stack and changes nothing:

```bash
(
  set -a && . ./deploy/.env && set +a &&
  docker stack config -c deploy/swarm-stack.yml
)
```

Then deploy:

```bash
(
  set -a && . ./deploy/.env && set +a &&
  docker stack deploy -c deploy/swarm-stack.yml --with-registry-auth pricestalker
)
```

The parentheses keep the variables out of the rest of your shell session.
`deploy/.env` is ignored by git.

Keep the stack name `pricestalker` for an existing install. It is part of the
database volume's name, so another name starts with an empty database.

## Deploy with Portainer

Portainer does not read `deploy/.env` from the repository. Enter the variables in
the stack itself:

1. Open the stack, or create one named `pricestalker` under **Stacks → Add stack**.
2. Under **Environment variables**, load your `deploy/.env` with **Load variables
   from .env file**, or switch to **Advanced mode** and paste its contents.
3. Check that all eight required variables are listed, and `PRICESTALKER_TAG` if
   you use one.
4. Deploy or update the stack.

If the stack comes from a Git repository with automatic updates turned on, add
the variables **before** the new stack file reaches the branch Portainer follows.
Otherwise the automatic update fails until they are set.

A stack that was created with `docker stack deploy` can't be edited in Portainer.
Update it from the command line.
