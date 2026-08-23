#!/bin/sh
set -eu

image_name="${IMAGE_NAME:-camp-monopoly-2026:local}"

docker build --pull -t "${image_name}" .

if [ "${PUSH_IMAGE:-false}" = "true" ]; then
  docker push "${image_name}"
else
  echo "Built ${image_name}. Set PUSH_IMAGE=true and IMAGE_NAME=<registry/image:tag> to push it."
fi
