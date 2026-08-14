//#region lib/types/invariant.js
/**
* Package-owned invariant companion for `@deepseek-ai/dsh-knowledge`.
* @module @deepseek-ai/dsh-knowledge/invariant
*/
const PACKAGE_NAME = "@deepseek-ai/dsh-knowledge";
/** Cordis companion plugin name. */
const name = "dsh-knowledge-invariant";
/** Service required before the companion can reserve package ownership. */
const inject = ["invariants"];
/**
* No runtime invariant: the knowledge base is plain workspace state and the
* tools expose no package-owned event or snapshot that an independent
* companion can observe.
*/
const install = () => {};
/**
* Register this package's invariant companion.
* @param ctx - Cordis context carrying the invariant service.
* @returns the installed registration's disposer after setup succeeds.
*/
const apply = (ctx) => Promise.resolve(ctx.invariants.register(PACKAGE_NAME, install));
//#endregion
export { apply, inject, name };
