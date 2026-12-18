// The ways an app could take client/bff-client.js, a classic script that sets one global.
//   tag-public    <script src="/bff-client.js">, the file in the bundler's copied directory
//   tag-source    <script src="/src/bff-client.js">, the file among the sources
//   side-effect   import './bff-client.js'
//   named         import { session } from './bff-client.js'
//   default       import BffClient from './bff-client.js'
//   url           import clientUrl from './bff-client.js?url'  (Vite only)
export const VARIANTS = {
  'tag-public': { tag: '<script src="/bff-client.js"></script>', entry: 'tag' },
  'tag-source': { tag: '<script src="/src/bff-client.js"></script>', entry: 'tag' },
  'side-effect': { tag: '', entry: 'side-effect' },
  named: { tag: '', entry: 'named' },
  default: { tag: '', entry: 'default' },
  url: { tag: '', entry: 'url', viteOnly: true },
};
