// One webpack configuration; RIG_WEBPACK picks the variant.
//   dev-default  mode development, style-loader, devtool and every devServer setting at its default
//                but two this run could not leave alone: the port and a loopback listen address
//   build        mode production, names under assets/ with [contenthash], CSS extracted
const path = require('node:path');
const HtmlWebpackPlugin = require('html-webpack-plugin');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const CopyPlugin = require('copy-webpack-plugin');

const env = process.env;
const variant = env.RIG_WEBPACK || 'dev-default';
const production = variant.startsWith('build');

const devServer = { host: '127.0.0.1', port: Number(env.RIG_PORT || 5174) };
if (env.RIG_ALLOWED) devServer.allowedHosts = [env.RIG_ALLOWED];
// 'auto://0.0.0.0:0/ws' tells the hot-reload client to take protocol, host and port from the page.
if (env.RIG_WS_URL) devServer.client = { webSocketURL: env.RIG_WS_URL };
// Off by default in webpack-dev-server: with it a path that names no file answers the document.
if (env.RIG_HISTORY) devServer.historyApiFallback = true;

module.exports = {
  mode: production ? 'production' : 'development',
  entry: './src/main.webpack.js',
  ...(env.RIG_DEVTOOL ? { devtool: env.RIG_DEVTOOL } : {}),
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
      { test: /\.css$/, use: [production ? MiniCssExtractPlugin.loader : 'style-loader', 'css-loader'] },
      { test: /\.(png|woff2)$/, type: 'asset' },
    ],
  },
  plugins: [
    new HtmlWebpackPlugin({ template: './webpack.index.html' }),
    ...(production ? [new MiniCssExtractPlugin({ filename: 'assets/[name].[contenthash].css', chunkFilename: 'assets/[name].[contenthash].css' })] : []),
    new CopyPlugin({ patterns: [{ from: 'public', to: '.' }] }),
  ],
  devServer,
};
