import { describe, expect, expectTypeOf, it } from "vitest";
import { defineState, type Mock, type Reply, random, uuid } from "../src/index.ts";

describe("random", () => {
  it("resta tra gli estremi e li raggiunge entrambi", () => {
    const values = new Set(Array.from({ length: 1000 }, () => random(1, 3)));
    expect([...values].sort()).toEqual([1, 2, 3]);
  });
});

describe("uuid", () => {
  it("genera UUID versione 4 diversi", () => {
    const values = Array.from({ length: 200 }, uuid);
    for (const value of values) {
      expect(value).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    }
    expect(new Set(values).size).toBe(values.length);
  });
});

describe("tipi degli handler", () => {
  const state = defineState({ users: [{ email: "anna@example.com" }] });
  const mock: Mock<{ id: string }, typeof state> = (handler) => handler;

  it("params e state vengono dalla route, il body è unknown se non è dichiarato", () => {
    mock((context) => {
      expectTypeOf(context.params).toEqualTypeOf<{ id: string }>();
      expectTypeOf(context.state.users[0]).toEqualTypeOf<{ email: string } | undefined>();
      expectTypeOf(context.body).toBeUnknown();
      return context.reply(204);
    });
  });

  it("il body dichiarato è tipizzato", () => {
    mock<{ email: string }>(({ body, reply }) => {
      expectTypeOf(body).toEqualTypeOf<{ email: string }>();
      // @ts-expect-error `emial` non esiste
      body.emial;
      return reply(200);
    });
  });

  it("si può restituire solo il risultato di reply", () => {
    expectTypeOf<{ status: number }>().not.toExtend<Reply>();
    // @ts-expect-error un oggetto qualsiasi non è una risposta
    mock(() => ({ status: 200 }));
  });
});
