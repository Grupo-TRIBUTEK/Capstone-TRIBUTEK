import { describe, it, expect, vi } from 'vitest'
import { parseId } from './parse.js'
import { validarFirmaDeclarada } from './file-signature.js'
vi.mock('../prisma/prisma.service.js', () => ({ PrismaService: class {} }))
import { ClientesService } from '../clientes/clientes.service.js'
import { ServiciosService } from '../servicios/servicios.service.js'
const valid = { tipoCliente: 'Persona', rut: '19000001-K', nombreRazonSocial: 'QA Ficticio', estado: 'Activo' }
const create = vi.fn(async (data: any) => ({ id: 1n, ...data }))
const clients = () => new ClientesService({ db: { orm: { public: { Cliente: { create } } } } } as any, {} as any)
describe('Regresiones de entradas identificadas en auditoría', () => {
  for (const id of ['0', '-1', 'abc', '9223372036854775808', '9999999999999999999999999999']) {
    it(`rechaza identificador fuera de rango ${id}`, () => expect(() => parseId(id, 'id')).toThrow())
  }
  it('admite el máximo bigint PostgreSQL sin perder precisión', () => expect(parseId('9223372036854775807', 'id')).toBe(9223372036854775807n))
  for (const [name,patch] of [['nombre', {nombreRazonSocial:''}], ['correo',{emailContacto:'sin-arroba'}], ['tipo',{tipoCliente:'Inventado'}], ['estado',{estado:'Inventado'}], ['longitud',{nombreRazonSocial:'a'.repeat(181)}]] as const) {
    it(`rechaza cliente inválido ${name} antes de persistir`, async () => {
      create.mockClear()
      await expect(clients().crearCliente({...valid,...patch})).rejects.toThrow()
      expect(create).not.toHaveBeenCalled()
    })
  }
  it('traduce unicidad del RUT a conflicto sin ocultar errores diferentes', async () => {
    create.mockRejectedValueOnce({ cause: { code:'23505' } })
    await expect(clients().crearCliente(valid)).rejects.toMatchObject({status:409})
    create.mockRejectedValueOnce(new Error('Fallo ajeno'))
    await expect(clients().crearCliente(valid)).rejects.toThrow('Fallo ajeno')
  })
  for (const nombre of [undefined,123]) {
    it(`rechaza nombre de servicio de tipo ${typeof nombre}`, async () => {
      const service = new ServiciosService({} as any)
      await expect(service.crearServicio({nombre} as any)).rejects.toMatchObject({status:400})
    })
  }
  it('rechaza fecha inválida de asignación antes de actualizar', async () => {
    const update = vi.fn()
    const service = new ServiciosService({ db: { orm: { public: {
      Cliente: { where: () => ({first: async () => ({id:1n})}) },
      Servicio: { where: () => ({first: async () => ({id:1n})}) },
      ClienteServicio: { where: () => ({first: async () => ({id:1n}), update}) },
    } } } } as any)
    await expect(service.actualizarAsignacion('1', {clienteId:'1',servicioId:'1',estado:'Activo',fechaInicio:'2026-02-30'})).rejects.toMatchObject({status:400})
    expect(update).not.toHaveBeenCalled()
  })
  for (const [mime,name] of [['application/pdf','falso.pdf'],['image/png','falso.png'],['image/jpeg','falso.jpg']]) {
    it(`rechaza firma incompatible ${mime}`, () => expect(() => validarFirmaDeclarada({ originalname:name,mimetype:mime,buffer:Buffer.from('<html>ficticio</html>') })).toThrow())
  }
  it('conserva PDF válido y formatos documentales no restringidos', () => {
    expect(() => validarFirmaDeclarada({originalname:'qa.pdf',mimetype:'application/pdf',buffer:Buffer.from('%PDF-1.4\n%%EOF')})).not.toThrow()
    expect(() => validarFirmaDeclarada({originalname:'qa.csv',mimetype:'text/csv',buffer:Buffer.from('A,B\n1,2')})).not.toThrow()
  })
})
