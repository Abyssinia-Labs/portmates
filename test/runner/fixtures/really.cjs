/** Where a server's socket is, whatever its address() says. */
module.exports = (server) => {
  const name = {};
  server._handle.getsockname(name);
  return { address: name.address, port: name.port };
};
