// One webpack configuration; RIG_WEBPACK picks the variant.
//   dev-default  mode development, style-loader, every devServer and devtool setting at its default
//   dev-min      the same with devtool 'source-map' and CSS extracted to files
//   build        mode production, names under assets/ with [contenthash], CSS extracted
//   build-style  the same with style-loader in place of extraction
// Running webpack with no configuration file at all is the "stock" case, run separately.
const path = require('node:path');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const CopyPlugin = require('copy-webpack-plugin');

const env = process.env;
const variant = env.RIG_WEBPACK || 'dev-default';
const production = variant.startsWith('build');
const extract = variant === 'dev-min' || variant === 'build';

const devServer = {};
if (env.RIG_ALLOWED) devServer.allowedHosts = [env.RIG_ALLOWED];
// 'auto://0.0.0.0:0/ws' tells the hot-reload client to take protocol, host and port from the page.
if (env.RIG_WS_URL) devServer.client = { webSocketURL: env.RIG_WS_URL };
if (env.RIG_PROXY) {
  devServer.proxy = [{ context: ['/api'], target: env.RIG_PROXY, ...(env.RIG_PROXY_REWRITE ? { pathRewrite: { '^/api/echo': '' } } : {}) }];
}

module.exports = {
  mode: production ? 'production' : 'development',
  entry: './src/main.webpack.js',
  ...(variant === 'dev-min' ? { devtool: 'source-map' } : {}),
  ...(env.RIG_SOURCEMAP ? { devtool: env.RIG_SOURCEMAP } : {}),
  output: {
    path: path.resolve(__dirname, env.RIG_OUT || 'dist-webpack'),
    publicPath: env.RIG_BASE || '/',
    clean: true,
    ...(production ? {
      filename: 'assets/[name].[contenthash].js',
      chunkFilename: 'assets/[name].[contenthash].js',
      assetModuleFilename: 'assets/[name].[contenthash][ext]',
    } : {}),
  },
  module: {
    rules: [
      { test: /\.css$/, use: [extract ? MiniCssExtractPlugin.loader : 'style-loader', 'css-loader'] },
      { test: /\.(png|woff2)$/, type: 'asset' },
    ],
  },
  plugins: [
    new HtmlWebpackPlugin({ template: './webpack.index.html' }),
    ...(extract ? [new MiniCssExtractPlugin(production ? { filename: 'assets/[name].[contenthash].css', chunkFilename: 'assets/[name].[contenthash].css' } : {})] : []),
    new CopyPlugin({ patterns: [{ from: 'public', to: '.' }] }),
  ],
  devServer,
  ...(env.RIG_VERBOSE ? { infrastructureLogging: { level: 'verbose' } } : {}),
};
