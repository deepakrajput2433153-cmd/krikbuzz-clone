# Cross-instance check; needs redis-server
export REDIS_URL=redis://localhost:6379 DB_PATH=/tmp/two.db JWT_SECRET=x; rm -f /tmp/two.db*
redis-server --daemonize yes >/dev/null; sleep 1
PORT=3000 node server.js >/tmp/a.log 2>&1 & A=$!; sleep 2
PORT=3001 SIMULATOR=0 node server.js >/tmp/b.log 2>&1 & B=$!; sleep 1
node scripts/load.mjs http://localhost:3001; echo follower_exit=$?
kill $A $B; redis-cli shutdown nosave; grep -i error /tmp/a.log /tmp/b.log
