#!/bin/sh
set -eu

docker compose exec monopoly-web yarn initdata
