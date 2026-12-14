import { describe, expect, it } from "vitest";
import { calcular, categorizar, mesesEntre, parcelaDoMes, restante, somarMeses } from "./calc";

describe("calcular", () => {
  it("fecha a conta do mes", () => {
    const c = calcular(
      [
        { id: 1, grupo: "pessoal", item: "Condomínio", valor: 900, dia: 14, exemplo: 0, pago: true },
        { id: 2, grupo: "operacao", item: "Assinatura de IA", valor: 1200, dia: 13, exemplo: 0 },
      ],
      [{ id: 1, data: "2026-11-03", grupo: "pessoal", descricao: "Farmácia", valor: 100 }],
      [{ id: 1, data: "2026-11-05", descricao: "Salário", valor: 5000 }],
      [{ id: 1, descricao: "Empréstimo", valor: 300, n: 1, parcelas: 10, dia: 5, pago: false }],
    );
    expect(c.entrou).toBe(5000);
    expect(c.fixas).toBe(2100);
    expect(c.dividas).toBe(300);
    expect(c.avulsos).toBe(100);
    expect(c.saiu).toBe(2500);
    expect(c.sobra).toBe(2500);
    expect(c.pago).toBe(1000);
    expect(c.aPagar).toBe(1500);
  });

  it("parcela do mes, primeira diferente e o que falta", () => {
    const p = { id: 1, descricao: "Acordo do cartão", valor_parcela: 100, valor_primeira: 600, parcelas: 60, inicio: "2026-12", dia: 20, nota: null };
    expect(parcelaDoMes(p, "2026-11")).toBeNull();
    expect(parcelaDoMes(p, "2026-12")).toMatchObject({ n: 1, valor: 600 });
    expect(parcelaDoMes(p, "2027-01")).toMatchObject({ n: 2, valor: 100 });
    expect(parcelaDoMes(p, "2031-11")).toMatchObject({ n: 60, valor: 100 });
    expect(parcelaDoMes(p, "2031-12")).toBeNull();
    expect(parcelaDoMes({ ...p, inicio: null }, "2026-12")).toBeNull();
    expect(restante(p, 0)).toBe(600 + 59 * 100);
    expect(restante(p, 1)).toBe(59 * 100);
    expect(restante(p, 60)).toBe(0);
    expect(somarMeses("2026-11", 2)).toBe("2027-01");
    expect(mesesEntre("2026-11", "2027-01")).toBe(2);
  });
});

describe("categorizar", () => {
  it("separa anuncios, comida, compras e pessoas", () => {
    expect(categorizar("Anúncios Meta", "operacao")).toBe("anuncios");
    expect(categorizar("Anúncios TikTok")).toBe("anuncios");
    expect(categorizar("iFood")).toBe("comida");
    expect(categorizar("Pix Marketplace")).toBe("compras");
    expect(categorizar("Pix Maria")).toBe("pessoas");
    expect(categorizar("Pix Banco Inter")).toBe("outros");
    expect(categorizar("Fatura do cartão")).toBe("cartao");
    expect(categorizar("Serasa (acordo quitado)")).toBe("dividas");
    expect(categorizar("Mercado Livre")).toBe("compras");
    expect(categorizar("Supermercado")).toBe("mercado");
    expect(categorizar("Combustível")).toBe("transporte");
    expect(categorizar("Coisa nova", "operacao")).toBe("ferramentas");
    expect(categorizar("Coisa nova")).toBe("outros");
  });
});
