import { parseId, parseFechaIsoOpcional } from '../common/parse.js'
/**
 * Lógica de catálogo de servicios y asignaciones a clientes. Aquí se coordinan validaciones y operaciones del módulo.
 */
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import 'temporal-polyfill/global';
import 'temporal-polyfill/types/global';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreateAsignacionServicioDto } from './dto/create-asignacion-servicio.dto.js';
import { CreateServicioDto } from './dto/create-servicio.dto.js';

@Injectable()
export class ServiciosService {
  constructor(private readonly prisma: PrismaService) {}

  /** Lista el catálogo de servicios y aplica la búsqueda cuando corresponde. */
  async obtenerServicios(buscar?: string) {
    const textoBusqueda = buscar?.trim();
    const servicios = await this.prisma.db.orm.public.Servicio.orderBy((servicio) =>
      servicio.id.desc(),
    ).all();

    if (!textoBusqueda) return servicios;

    return servicios.filter((servicio) =>
      `${servicio.nombre} ${servicio.descripcion ?? ''}`
        .toLocaleLowerCase()
        .includes(textoBusqueda.toLocaleLowerCase()),
    );
  }

  /** Exige un nombre y crea el servicio en el catálogo. */
  async crearServicio(datos: CreateServicioDto) {
    if (typeof datos?.nombre !== 'string') throw new BadRequestException('El nombre del servicio debe ser texto.');
    const nombre = datos.nombre.trim();
    if (nombre.length > 100) throw new BadRequestException('El nombre del servicio es demasiado largo.');
    if (!nombre) throw new ConflictException('El nombre del servicio es obligatorio.');

    return this.prisma.db.orm.public.Servicio.create({
      nombre,
      descripcion: datos.descripcion?.trim() || null,
      activo: datos.activo ?? true,
    } as any);
  }

  /** Valida el nombre y actualiza un servicio existente. */
  async actualizarServicio(id: string, datos: CreateServicioDto) {
    if (typeof datos?.nombre !== 'string') throw new BadRequestException('El nombre del servicio debe ser texto.');
    const nombre = datos.nombre.trim();
    if (nombre.length > 100) throw new BadRequestException('El nombre del servicio es demasiado largo.');
    if (!nombre) throw new ConflictException('El nombre del servicio es obligatorio.');

    const servicio = await this.prisma.db.orm.public.Servicio.where({
      id: parseId(id, 'id'),
    }).first();
    if (!servicio) throw new NotFoundException('Servicio no encontrado.');

    return this.prisma.db.orm.public.Servicio.where({ id: parseId(id, 'id') }).update({
      nombre,
      descripcion: datos.descripcion?.trim() || null,
      activo: datos.activo ?? servicio.activo,
    } as any);
  }

  /** Relaciona asignaciones con sus clientes y servicios para el listado. */
  async obtenerAsignaciones() {
    const [asignaciones, servicios, clientes] = await Promise.all([
      this.prisma.db.orm.public.ClienteServicio.orderBy((asignacion) =>
        asignacion.id.desc(),
      ).all(),
      this.prisma.db.orm.public.Servicio.all(),
      this.prisma.db.orm.public.Cliente.all(),
    ]);

    const serviciosPorId = new Map(
      servicios.map((servicio) => [String(servicio.id), servicio]),
    );
    const clientesPorId = new Map(
      clientes.map((cliente) => [String(cliente.id), cliente]),
    );

    return asignaciones.map((asignacion) => ({
      ...asignacion,
      servicio: serviciosPorId.get(String(asignacion.servicioId)) ?? null,
      cliente: clientesPorId.get(String(asignacion.clienteId) ?? '') ?? null,
    }));
  }

  /** Comprueba cliente y servicio y revisa relaciones existentes antes de asignar. */
  async crearAsignacion(datos: CreateAsignacionServicioDto) {
    await this.validarReferencias(datos.clienteId, datos.servicioId);
    const existente = await this.prisma.db.orm.public.ClienteServicio.where({
      clienteId: parseId(datos.clienteId, 'clienteId'),
      servicioId: parseId(datos.servicioId, 'servicioId'),
    }).first();

    if (existente) {
      throw new ConflictException('El servicio ya está asociado a este cliente.');
    }

    return this.prisma.db.orm.public.ClienteServicio.create({
      clienteId: parseId(datos.clienteId, 'clienteId'),
      servicioId: parseId(datos.servicioId, 'servicioId'),
      fechaInicio: parseFechaIsoOpcional(datos.fechaInicio, 'fechaInicio'),
      fechaTermino: parseFechaIsoOpcional(datos.fechaTermino, 'fechaTermino'),
      estado: datos.estado,
    } as any);
  }

  /** Valida referencias y modifica una asignación existente. */
  async actualizarAsignacion(id: string, datos: CreateAsignacionServicioDto) {
    await this.validarReferencias(datos.clienteId, datos.servicioId);
    const asignacion = await this.prisma.db.orm.public.ClienteServicio.where({
      id: parseId(id, 'id'),
    }).first();
    if (!asignacion) throw new NotFoundException('Asignación no encontrada.');

    return this.prisma.db.orm.public.ClienteServicio.where({ id: parseId(id, 'id') }).update({
      clienteId: parseId(datos.clienteId, 'clienteId'),
      servicioId: parseId(datos.servicioId, 'servicioId'),
      fechaInicio: parseFechaIsoOpcional(datos.fechaInicio, 'fechaInicio'),
      fechaTermino: parseFechaIsoOpcional(datos.fechaTermino, 'fechaTermino'),
      estado: datos.estado,
    } as any);
  }

  /** Finaliza una asignación conservando su registro. */
  async finalizarAsignacion(id: string) {
    const asignacion = await this.prisma.db.orm.public.ClienteServicio.where({
      id: parseId(id, 'id'),
    }).first();
    if (!asignacion) throw new NotFoundException('Asignación no encontrada.');

    return this.prisma.db.orm.public.ClienteServicio.where({ id: parseId(id, 'id') }).update({
      estado: 'FINALIZADO',
      fechaTermino: Temporal.Now.plainDateISO('America/Santiago'),
    } as any);
  }

  /** Consulta cliente y servicio en paralelo y exige que ambos existan. */
  private async validarReferencias(clienteId: string, servicioId: string) {
    const [cliente, servicio] = await Promise.all([
      this.prisma.db.orm.public.Cliente.where({ id: parseId(clienteId, 'clienteId') }).first(),
      this.prisma.db.orm.public.Servicio.where({ id: parseId(servicioId, 'servicioId') }).first(),
    ]);

    if (!cliente) throw new NotFoundException('Cliente no encontrado.');
    if (!servicio) throw new NotFoundException('Servicio no encontrado.');
  }
}
