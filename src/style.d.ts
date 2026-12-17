/** esbuild imports scoped styles as text. */
declare module '*.css' {
  const css: string
  export default css
}
