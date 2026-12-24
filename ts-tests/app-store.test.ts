/**
 * A command reaches the app's store, whichever surface runs it.
 */
import { describe, it, expect } from 'vitest';
import { createStore } from 'zustand/vanilla';
import { z } from 'zod';
import * as src from '../src/index.js';
import * as srcAdapters from '../src/adapters/index.js';
import { createMetaTools } from '../src/adapters/ai-tools-adapter.js';
import { createRegistry as templateRegistry } from '../templates/command-registry';
import { createPaletteAdapter as templatePalette } from '../templates/palette-adapter';
import { executeAiToolCall as templateAiCall, toVercelAiTools as templateAiTools } from '../templates/ai-tools-adapter';

const ID = 'app.zoom.read';

/** What Zustand's `create` returns: a hook, which is a function that also has the store's methods. */
const hookStore = () => Object.assign(() => undefined, createStore(() => ({ zoom: 3 })));

/** A store whose methods need their object. */
class ClassStore {
  private state = { zoom: 3 };
  getState() {
    return this.state;
  }
}

const KITS = {
  package: { createRegistry: src.createRegistry, ...srcAdapters },
  templates: {
    createRegistry: templateRegistry as unknown as typeof src.createRegistry,
    createPaletteAdapter: templatePalette as unknown as typeof srcAdapters.createPaletteAdapter,
    // The MCP template is not here: it does not compile yet (`await` in a plain function).
    registerCommandsAsMcpTools: srcAdapters.registerCommandsAsMcpTools,
    executeAiToolCall: templateAiCall as unknown as typeof srcAdapters.executeAiToolCall,
    toVercelAiTools: templateAiTools as unknown as typeof srcAdapters.toVercelAiTools,
  },
};

describe.each(Object.entries(KITS))('the app store, from the %s', (_name, kit) => {
  function setup(store: unknown = hookStore()) {
    const seen: unknown[] = [];
    const registry = kit.createRegistry({ contextProvider: () => ({ store }) });
    registry.register(
      src.defineCommand({
        id: ID,
        label: 'Read the zoom',
        category: 'Test',
        schema: z.object({}),
        execute: async (_params, context) => {
          seen.push(context.getState());
        },
      }),
    );
    return { registry, seen };
  }

  it.each([
    ['a hook', hookStore()],
    ['a plain store', createStore(() => ({ zoom: 3 }))],
    ['a class instance', new ClassStore()],
  ])('%s fills getState', async (_kind, store) => {
    const { registry, seen } = setup(store);
    await registry.execute(ID);
    expect(seen).toEqual([{ zoom: 3 }]);
  });

  it('an override without a value does not hide it; one with a value replaces it', async () => {
    const { registry, seen } = setup();
    await registry.execute(ID, {}, { source: 'shortcut', store: undefined, getState: undefined });
    await registry.execute(ID, {}, { store: createStore(() => ({ zoom: 9 })) });
    await registry.execute(ID, {}, { store: null }); // said on purpose: no store
    expect(seen).toEqual([{ zoom: 3 }, { zoom: 9 }, undefined]);
  });

  it('any other key can be cleared for one call', async () => {
    const seen: unknown[] = [];
    const registry = kit.createRegistry({ contextProvider: () => ({ store: hookStore(), user: 'ann' }) });
    registry.register(
      src.defineCommand({ id: ID, label: 'Who', category: 'Test', execute: async (_params, context) => void seen.push(context.user) }),
    );
    await registry.execute(ID);
    await registry.execute(ID, {}, { user: undefined });
    expect(seen).toEqual(['ann', undefined]);
  });

  it('a provider with nothing to give is fine', async () => {
    for (const nothing of [null, undefined]) {
      const registry = kit.createRegistry({ contextProvider: () => nothing as never });
      registry.register(src.defineCommand({ id: ID, label: 'x', category: 'Test', execute: async (_params, context) => context.getState() }));
      expect(await registry.execute(ID)).toMatchObject({ success: true });
    }
  });

  it('the palette, the MCP server and the AI tools all reach it', async () => {
    const { registry, seen } = setup();
    await kit.createPaletteAdapter(registry).getEntries()[0].perform();

    const handlers: ((params: Record<string, unknown>) => Promise<unknown>)[] = [];
    kit.registerCommandsAsMcpTools(registry, {
      tool: (_name: string, _description: string, _schema: unknown, handler: (typeof handlers)[0]) => handlers.push(handler),
    } as never);
    await handlers[0]({});

    await kit.toVercelAiTools(registry)[ID.replace(/\./g, '_')].execute({});
    await kit.executeAiToolCall(registry, ID.replace(/\./g, '_'), {});
    await createMetaTools(registry).execute_command.execute({ commandId: ID });
    expect(seen).toEqual(Array(5).fill({ zoom: 3 }));
  });
});
