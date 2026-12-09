import { describe, expect, it } from "vitest";
import { problemeCleIa } from "@/scan/ia";

describe("clé Anthropic", () => {
  it("détecte une clé absente ou collée masquée", () => {
    expect(problemeCleIa("")).toMatch(/manquante/);
    expect(problemeCleIa("sk-ant-a•••••")).toMatch(/caractères masqués/);
    expect(problemeCleIa("sk-ant api")).toMatch(/invalide/);
  });
  it("accepte une clé normale, même avec un retour à la ligne final", () => {
    expect(problemeCleIa("sk-ant-api03-AbC_dEf-123\n")).toBeNull();
  });
});

describe("erreurs Anthropic traduites", () => {
  it("crédit épuisé, clé refusée, surcharge : message clair en français", async () => {
    const { default: Anthropic } = await import("@anthropic-ai/sdk");
    const { traduireErreurIa, IaError } = await import("@/scan/ia");
    const credit = traduireErreurIa(new Anthropic.APIError(400, { type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API." } }, "400 Your credit balance is too low to access the Anthropic API.", new Headers()));
    expect(credit).toBeInstanceOf(IaError);
    expect((credit as Error).message).toMatch(/Crédit Anthropic épuisé/);
    expect((traduireErreurIa(new Anthropic.APIError(401, undefined, "401 invalid x-api-key", new Headers())) as Error).message).toMatch(/Clé Anthropic refusée/);
    expect((traduireErreurIa(new Anthropic.APIError(529, undefined, "Overloaded", new Headers())) as Error).message).toMatch(/indisponible/);
    const autre = new Error("réseau");
    expect(traduireErreurIa(autre)).toBe(autre);
  });
});
