// free-port: prints a free loopback port for a test step whose child binds it later (test.sh). It lies below the ephemeral range (Linux: 32768 and up), so no
// outgoing connection of a parallel step can take it between this check and the bind, as happens with listen(0) on a busy machine.
const net = require('node:net');
const LOW = 20000, HIGH = 32000;

function pick(triesLeft) {
  const port = LOW + Math.floor(Math.random() * (HIGH - LOW));
  const s = net.createServer();
  s.once('error', () => (triesLeft > 1 ? pick(triesLeft - 1) : process.exit(1)));
  s.listen(port, '127.0.0.1', () => s.close(() => console.log(port)));
}

pick(50);
