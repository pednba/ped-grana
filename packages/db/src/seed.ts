import { ulid } from '@ped/core';
import { eq } from 'drizzle-orm';
import { withActor, type Db } from './open';
import { categories, settings } from './schema';

/** Categorias e subcategorias iniciais (as mesmas do protótipo). Editáveis depois pela UI. */
export const DEFAULT_CATEGORIES: Record<string, string[]> = {
  Mercado: ['Supermercado', 'Hortifrúti', 'Delivery de mercado'],
  Restaurantes: ['Delivery', 'Restaurante', 'Café e padaria'],
  Saúde: ['Farmácia', 'Consultas e exames', 'Plano de saúde', 'Ótica'],
  Assinaturas: ['Streaming', 'Software', 'Academia'],
  Transporte: ['App de transporte', 'Combustível', 'Estacionamento'],
  Vestuário: ['Roupas', 'Calçados'],
  Casa: ['Contas da casa', 'Manutenção'],
  Compras: ['Eletrônicos', 'Presentes', 'Diversos'],
  Viagem: ['Passagens', 'Hospedagem'],
  Educação: ['Cursos', 'Livros'],
  Lazer: ['Eventos', 'Hobbies'],
  'Tarifas e encargos': ['Anuidade', 'Juros e multa', 'IOF', 'Tarifa bancária'],
};

const SEED_KEY = 'seed.categories';

/** Idempotente: só roda uma vez por banco (marca em settings). */
export function seedCategories(db: Db): number {
  const done = db.select().from(settings).where(eq(settings.key, SEED_KEY)).get();
  if (done) return 0;
  let n = 0;
  withActor(db, 'system', (tx) => {
    for (const [parent, subs] of Object.entries(DEFAULT_CATEGORIES)) {
      const parentId = ulid();
      tx.insert(categories).values({ id: parentId, name: parent, isSystem: true }).run();
      n++;
      for (const sub of subs) {
        tx.insert(categories).values({ id: ulid(), parentId, name: sub, isSystem: true }).run();
        n++;
      }
    }
    tx.insert(settings)
      .values({ key: SEED_KEY, valueJson: JSON.stringify({ at: new Date().toISOString() }) })
      .run();
  });
  return n;
}
