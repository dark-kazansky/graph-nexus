import * as KL from '../esm';

declare global {
  /**
   * With the KeyLines UMD bundle, KeyLines is always available in the global
   * scope, even in module loader environments.
   */
  const KeyLines: KL.KeyLines;
}

export = KL;
