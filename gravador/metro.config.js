
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// Permite carregar arquivos WebAssembly (.wasm).
if (!config.resolver.assetExts.includes('wasm')) {
  config.resolver.assetExts.push('wasm');
}

// Cabeçalhos necessários para o SQLite funcionar na Web.
config.server.enhanceMiddleware = (middleware) => {
  return (req, res, next) => {
    res.setHeader(
      'Cross-Origin-Embedder-Policy',
      'credentialless'
    );

    res.setHeader(
      'Cross-Origin-Opener-Policy',
      'same-origin'
    );

    middleware(req, res, next);
  };
};

module.exports = config;

