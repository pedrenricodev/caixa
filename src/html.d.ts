declare module "*.html" {
  const conteudo: string;
  export default conteudo;
}

declare module "*.png" {
  const dados: ArrayBuffer;
  export default dados;
}
