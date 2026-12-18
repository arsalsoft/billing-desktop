// Files the bundler turns into URLs or styles.
declare module '*.png' {
  const src: string;
  export default src;
}
declare module '*.svg' {
  const src: string;
  export default src;
}
declare module '*.css';
declare module '*?url' {
  const src: string;
  export default src;
}
