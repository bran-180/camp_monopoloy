# 2024_camp

This is the website of game "Monopoly" in NTUEE camp for freshman!

2022: By rayray2002, jerry1249756 and hackhaha1\
2023: By lin-1214
2024: By trix0831

## Development
### Install packages
```bash
yarn install-all
```


### Frontend
```bash
cd frontend
yarn start
```

### Backend
```bash
cd backend
yarn initdata
yarn server
```
## Deployment

### Local
```bash
yarn build-frontend
yarn start
```

### Docker Compose (recommended)

The current game operations use MongoDB transactions so that cash, linked large
properties, and major-event updates cannot be partially written. MongoDB must
therefore be either an Atlas cluster or a replica set. The included Compose file
starts a persistent single-node replica set automatically.

```bash
docker compose up --build -d
```

The website is served at `http://localhost:2022`. The image always rebuilds the
frontend from the checked-out source, so a stale `frontend/build` directory is
not deployed.

To use MongoDB Atlas instead, set `MONGODB_URI` to the Atlas connection string
before starting Compose. Atlas already supports transactions.

Check deployment health with:

```bash
curl http://localhost:2022/api/health
```

`status: ok`, `connected: true`, and `transactionsSupported: true` are required
before game operation begins.

### Initialize game data

```bash
bash scripts/initdb.sh
```

### Optional image registry push

Set an explicit registry image and opt in to pushing it. The script no longer
pushes to a previous maintainer's Docker Hub account.

```bash
IMAGE_NAME=your-registry/camp-monopoly:2026 PUSH_IMAGE=true bash scripts/build_and_push.sh
```
