set -eu
titl=$1 wav=$2 expected=$3
port=18093

if "$titl" --version 2>&1 | grep -q "not found (required by"; then "$titl" --version; echo "titl needs a newer glibc than this image has"; exit 1; fi

if ldconfig -p | grep -q libgomp.so.1; then echo "this image already has libgomp, so the test proves nothing"; exit 1; fi
if out=$("$titl" install --download-model tiny 2>&1 </dev/null); then echo "$out"; echo "titl install should fail without libgomp"; exit 1; fi
echo "$out"
echo "$out" | grep -q "sudo apt install libgomp1" || { echo "titl install did not say how to fix the missing library"; exit 1; }

apt-get update -qq
apt-get install -y -qq --no-install-recommends libgomp1 curl ca-certificates >/dev/null
"$titl" install --download-model tiny </dev/null

config=~/.local/share/titl/config.json
server=$(sed -n 's/.*"server": *"\(.*\)".*/\1/p' "$config")
model=$(sed -n 's/.*"model": *"\(.*\)".*/\1/p' "$config")
"$server" -m "$model" --host 127.0.0.1 --port "$port" &
pid=$!
trap 'kill $pid 2>/dev/null || true' EXIT
for _ in $(seq 120); do curl -sf -o /dev/null "http://127.0.0.1:$port/" && break; sleep 0.5; done
text=$(curl -sf -F "file=@$wav" -F language=en "http://127.0.0.1:$port/inference")
echo "$text"
echo "$text" | grep -q "$expected"
