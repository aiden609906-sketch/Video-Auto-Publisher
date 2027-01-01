#!/bin/bash
set -e
cd -- "$(dirname -- "$0")"
/bin/bash ./stop.command
exec /bin/bash ./start.command
