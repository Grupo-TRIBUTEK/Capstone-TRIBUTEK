import type { PrismaService } from '../prisma/prisma.service.js'

type Database = PrismaService['db']
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]

/** Serializa cambios financieros por cliente dentro de PostgreSQL.
 * Adquirir antes de leer saldos. Se libera en commit o rollback.
 */
export async function bloquearCliente(db: Database, tx: Transaction, clienteId: bigint) {
  // El saldo se relee después de esperar, incluso si el servidor tiene otro aislamiento predeterminado.
  await tx.execute(db.raw.sql`SET TRANSACTION ISOLATION LEVEL READ COMMITTED`.affectedCount().build())
  const plan = db.raw.sql`SELECT id::text AS id FROM public.clientes WHERE id = ${clienteId} FOR UPDATE`
    .returnsRow({ id: 'pg/text@1' }).build()
  await tx.query(plan).toArray()
}
