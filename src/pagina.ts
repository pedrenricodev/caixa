import app from "./app.html";
import entrar from "./entrar.html";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Nome vem do wrangler.toml ([vars] NOME).
export const pagina = (nome = "Você"): string => {
  const n = nome.trim().slice(0, 40) || "Você";
  return app.replaceAll("{{NOME}}", esc(n)).replaceAll("{{INICIAL}}", esc(n.charAt(0).toUpperCase()));
};
export const ENTRAR = (erro: boolean): string =>
  entrar.replace("<!--ERRO-->", erro ? '<p class="erro">Senha errada. Tente de novo.</p>' : "");
