const path = require('node:path');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const CopyPlugin = require('copy-webpack-plugin');

module.exports = async () => {
  const { VARIANTS } = await import('./variants.mjs');
  const variant = VARIANTS[process.env.RIG_VARIANT];
  const production = process.env.RIG_MODE !== 'development';
  return {
    mode: production ? 'production' : 'development',
    ...(production ? {} : { devtool: 'source-map' }),
    entry: `./src/${variant.entry}.js`,
    output: { path: path.resolve(__dirname, 'dist-webpack'), publicPath: '/', clean: true, filename: production ? 'assets/[name].[contenthash].js' : '[name].js' },
    plugins: [
      new HtmlWebpackPlugin({ templateContent: require('node:fs').readFileSync(path.resolve(__dirname, 'index.html'), 'utf8').replace('<!--CLIENT-TAG-->', variant.tag).replace('<!--ENTRY-TAG-->', '') }),
      new CopyPlugin({ patterns: [{ from: 'public', to: '.' }] }),
    ],
    devServer: process.env.RIG_ALLOWED ? { allowedHosts: [process.env.RIG_ALLOWED], client: { webSocketURL: 'auto://0.0.0.0:0/ws' } } : {},
  };
};
