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
- Take a [database backup](../developer/DATABASE.md#2-database-backup) first.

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
