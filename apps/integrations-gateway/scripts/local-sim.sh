#!/bin/sh
# Local relay simulation, no Onshape sign-in needed:
#   fake Onshape (:4200) frames the gateway (:4000), which embeds an instance's panel.
# Instances: US is $US_URL when set (a local Carbon), else a fake on :4100;
# EU is a fake on :4101. The fakes answer by Onshape company id:
#   c1 -> US only, c2 -> EU only, both -> both, fail -> US errors, anything else -> neither.
# Logs and pids go to $LOG (default ./.sim). Stop with scripts/local-sim-stop.sh.
set -eu
cd "$(dirname "$0")/.."
LOG=${LOG:-./.sim}
mkdir -p "$LOG"
go build -o bin/gateway ./cmd/gateway
go build -o bin/fakeinstance ./cmd/fakeinstance
go build -o bin/fakeonshape ./cmd/fakeonshape

# Every ancestor is checked, so the fakes also allow Onshape itself: that way a
# dev-app extension pointed at the local gateway can embed them inside cad.onshape.com.
ANCESTORS="http://localhost:4000 http://localhost:4200 https://cad.onshape.com"
if [ -z "${US_URL:-}" ]; then
  ./bin/fakeinstance -addr :4100 -name "Carbon US (fake)" -secret dev-us -answer no \
    -per-company "c1=yes,both=yes,fail=error" -frame-ancestors "$ANCESTORS" >"$LOG/us.log" 2>&1 &
  echo $! >"$LOG/us.pid"
  US_URL=http://localhost:4100
fi
./bin/fakeinstance -addr :4101 -name "Carbon EU (fake)" -secret dev-eu -answer no \
  -per-company "c2=yes,both=yes" -frame-ancestors "$ANCESTORS" >"$LOG/eu.log" 2>&1 &
echo $! >"$LOG/eu.pid"

GATEWAY_INSTANCES="[{\"id\":\"us\",\"label\":\"Carbon US (local)\",\"baseUrl\":\"$US_URL\"},{\"id\":\"eu\",\"label\":\"Carbon EU (fake)\",\"baseUrl\":\"http://localhost:4101\"}]" \
GATEWAY_LOOKUP_SECRET_US=${GATEWAY_LOOKUP_SECRET_US:-dev-us} GATEWAY_LOOKUP_SECRET_EU=dev-eu \
GATEWAY_EXTRA_FRAME_ANCESTORS=http://localhost:4200 GATEWAY_NEGATIVE_CACHE_TTL=${GATEWAY_NEGATIVE_CACHE_TTL:-5s} \
  ./bin/gateway >"$LOG/gateway.log" 2>&1 &
echo $! >"$LOG/gateway.pid"

./bin/fakeonshape -addr :4200 -gateway http://localhost:4000 >"$LOG/onshape.log" 2>&1 &
echo $! >"$LOG/onshape.pid"

sleep 1
echo "US instance: $US_URL"
echo "open http://localhost:4200/?companyId=c1   (c2, both, fail, none, nobody)"
echo "logs: $LOG"
