import { isEmail } from 'class-validator'
import { parseId } from '../common/parse.js'
/**
 * Lógica de directorio de clientes y cuentas del portal. Aquí se coordinan validaciones y operaciones del módulo.
 */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import type { Varchar } from '@prisma/orm-postgres/target/codec-types';
import { randomBytes } from 'node:crypto';
import { credentialVersion } from '../auth/credential-version.js'
import 'temporal-polyfill/global';
import { PrismaService } from '../prisma/prisma.service.js';
import { formatoRutValido, RUT_MENSAJE } from '../common/rut.js'
import { CreateClienteDto } from './dto/create-cliente.dto.js';

@Injectable()
export class ClientesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwtService: JwtService,
  ) {}

  /** Guarda la ficha y, si se solicitó acceso al portal, prepara su cuenta e invitación. */
  async crearCliente(datos: CreateClienteDto) {
    const cliente = await this.tratarDuplicado(() => this.prisma.db.orm.public.Cliente.create({
      ...this.clienteData(datos),
      creadoEn: Temporal.Now.instant(),
    }));
    if (!datos.accesoPortal?.invitar) return this.serializarCliente(cliente);
    const usuario = await this.crearCuentaInvitada(
      cliente.id,
      datos.contactoPrincipal?.trim() || datos.nombreRazonSocial,
    );
    return {
      ...this.serializarCliente(cliente),
      accesoPortal: { activationUrl: await this.generarEnlaceActivacion(usuario.id) },
    };
  }

  /** Actualiza la ficha y procesa los cambios solicitados en la cuenta vinculada mediante UsuarioCliente. */
  async actualizarCliente(id: string, datos: CreateClienteDto) {
    const clienteId = parseId(id, 'clienteId');
    let vinculoPortal: any;
    let usuarioPortal: any;
    if (datos.accesoPortal) {
      const vinculos = await this.prisma.db.orm.public.UsuarioCliente.where({
        clienteId,
      }).all();
      vinculoPortal = vinculos.find((item: any) => item.esPrincipal) ?? vinculos[0];
      if (vinculoPortal) {
        usuarioPortal = await this.prisma.db.orm.public.Usuario.where({
          id: vinculoPortal.usuarioId,
        }).first();
      }
    }
    const nombreUsuario =
      datos.accesoPortal?.nombreUsuario !== undefined
        ? await this.validarNombreUsuario(
            datos.accesoPortal.nombreUsuario,
            usuarioPortal?.id,
          )
        : undefined;
    const emailUsuario =
      datos.accesoPortal?.email !== undefined
        ? await this.validarEmailUsuario(datos.accesoPortal.email, usuarioPortal?.id)
        : undefined;
    const cliente = await this.tratarDuplicado(() => this.prisma.db.orm.public.Cliente.where({
      id: clienteId,
    }).update(this.clienteData(datos)));

    if (datos.accesoPortal?.revocar && vinculoPortal) {
      await this.prisma.db.orm.public.UsuarioCliente.where({
        usuarioId: vinculoPortal.usuarioId,
        clienteId,
      }).delete();
      const otrosVinculos = await this.prisma.db.orm.public.UsuarioCliente.where({
        usuarioId: vinculoPortal.usuarioId,
      }).all();
      if (!otrosVinculos.length && usuarioPortal) {
        await this.prisma.db.orm.public.Usuario.where({ id: usuarioPortal.id }).update({
          activo: false,
        });
      }
      return this.serializarCliente(cliente);
    }

    if (usuarioPortal && (nombreUsuario || emailUsuario)) {
      await this.prisma.db.orm.public.Usuario.where({ id: usuarioPortal.id }).update({
        ...(nombreUsuario ? { nombreUsuario: nombreUsuario as Varchar<80> } : {}),
        ...(emailUsuario ? { email: emailUsuario as Varchar<150>, ...(emailUsuario !== usuarioPortal.email ? { emailVerificadoEn: null } : {}) } : {}),
      });
    }

    if (datos.accesoPortal?.invitar && !usuarioPortal) {
      const usuario = await this.crearCuentaInvitada(
        clienteId,
        datos.contactoPrincipal?.trim() || datos.nombreRazonSocial,
      );
      return {
        ...this.serializarCliente(cliente),
        accesoPortal: { activationUrl: await this.generarEnlaceActivacion(usuario.id) },
      };
    }
    if (datos.accesoPortal?.invitar && usuarioPortal && !usuarioPortal.activo) {
      return {
        ...this.serializarCliente(cliente),
        accesoPortal: {
          activationUrl: await this.generarEnlaceActivacion(usuarioPortal.id),
        },
      };
    }
    return this.serializarCliente(cliente);
  }

  /** Devuelve el estado de la cuenta vinculada al cliente sin entregar su contraseña. */
  async obtenerAccesoPortal(id: string) {
    const usuario = await this.buscarUsuarioPortal(id);
    if (!usuario) return { tieneAcceso: false };
    return {
      tieneAcceso: true,
      nombre: usuario.nombre,
      nombreUsuario: usuario.activo ? usuario.nombreUsuario : undefined,
      email: usuario.email,
      activo: usuario.activo,
      activationUrl: usuario.activo
        ? undefined
        : await this.generarEnlaceActivacion(usuario.id),
    };
  }

  /** Emite una invitación para una cuenta todavía pendiente; rechaza cuentas que ya están activas. */
  async generarNuevoEnlaceInvitacion(id: string) {
    const usuario = await this.buscarUsuarioPortal(id);
    if (!usuario || usuario.activo) {
      throw new BadRequestException('No hay una invitación pendiente para este cliente.');
    }
    return { activationUrl: await this.generarEnlaceActivacion(usuario.id) };
  }

  /** Genera un enlace temporal para cambiar la contraseña de una cuenta activa. */
  async generarEnlaceRestablecimiento(id: string) {
    const usuario = await this.buscarUsuarioPortal(id);
    if (!usuario || !usuario.activo) {
      throw new BadRequestException(
        'El portal no tiene una cuenta activa para restablecer.',
      );
    }
    const token = await this.jwtService.signAsync(
      { sub: usuario.id.toString(), purpose: 'reset-client-password', credentialVersion: credentialVersion(usuario.passwordHash) },
      { expiresIn: '24h' },
    );
    const frontendUrl = process.env['FRONTEND_URL'] || 'http://localhost:3000';
    return {
      resetUrl: `${frontendUrl}/activar-cuenta?modo=restablecer&token=${encodeURIComponent(token)}`,
    };
  }

  /** Busca la cuenta vinculada al cliente, prefiriendo el vínculo marcado como principal. */
  private async buscarUsuarioPortal(id: string) {
    const clienteId = parseId(id, 'clienteId');
    const vinculos = await this.prisma.db.orm.public.UsuarioCliente.where({
      clienteId,
    }).all();
    const vinculo = vinculos.find((item: any) => item.esPrincipal) ?? vinculos[0];
    if (!vinculo) return null;

    return this.prisma.db.orm.public.Usuario.where({ id: vinculo.usuarioId }).first();
  }

  /** Obtiene los clientes asociados al usuario autenticado para alimentar su portal. */
  async obtenerMisClientes(usuarioId: string) {
    const usuario = await this.prisma.db.orm.public.Usuario.where({
      id: BigInt(usuarioId),
    }).first();
    const rolCliente = await this.prisma.db.orm.public.Rol.where({
      nombre: 'CLIENTE' as Varchar<30>,
    }).first();
    if (!usuario || !usuario.activo || !rolCliente || usuario.rolId !== rolCliente.id) {
      throw new ForbiddenException(
        'Esta cuenta no tiene acceso activo al portal de clientes.',
      );
    }

    const vinculos = await this.prisma.db.orm.public.UsuarioCliente.where({
      usuarioId: usuario.id,
    }).all();
    const clientes = [];
    for (const vinculo of vinculos) {
      const cliente = await this.prisma.db.orm.public.Cliente.where({
        id: vinculo.clienteId,
      }).first();
      if (cliente) clientes.push({ ...cliente, id: cliente.id.toString() });
    }
    return { nombre: usuario.nombre, clientes };
  }

  /** Limpia y comprueba el identificador de acceso; si contiene @, lo normaliza a minúsculas. */
  private async validarNombreUsuario(nombre?: string, usuarioId?: bigint) {
    const identificador = nombre?.trim();
    const nombreUsuario = identificador?.includes('@')
      ? identificador.toLowerCase()
      : identificador;
    if (!nombreUsuario)
      throw new BadRequestException('Ingresa un nombre de usuario para el portal.');
    if (nombreUsuario.length > 80)
      throw new BadRequestException(
        'El nombre de usuario no puede superar los 80 caracteres.',
      );

    const usuarioExistente = await this.prisma.db.orm.public.Usuario.where({
      nombreUsuario: nombreUsuario as Varchar<80>,
    }).first();
    if (usuarioExistente && usuarioExistente.id !== usuarioId) {
      throw new BadRequestException('Ese nombre de usuario ya est? en uso.');
    }
    return nombreUsuario;
  }

  /** Normaliza el correo y comprueba formato y largo antes de utilizarlo en la cuenta. */
  private async validarEmailUsuario(email?: string, usuarioId?: bigint) {
    const correo = email?.trim().toLowerCase();
    if (!correo || correo.length > 150 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) {
      throw new BadRequestException(
        'Ingresa un correo electrónico válido de hasta 150 caracteres.',
      );
    }
    const usuarioExistente = await this.prisma.db.orm.public.Usuario.where({
      email: correo as Varchar<150>,
    }).first();
    if (usuarioExistente && usuarioExistente.id !== usuarioId) {
      throw new BadRequestException(
        'Ese correo electrónico ya está asociado a otra cuenta.',
      );
    }
    return correo;
  }

  /** Crea la cuenta con rol CLIENTE y su vínculo con la ficha para completar luego la activación. */
  private async crearCuentaInvitada(clienteId: bigint, nombre: string) {
    const rol = await this.prisma.db.orm.public.Rol.where({
      nombre: 'CLIENTE' as Varchar<30>,
    }).first();
    if (!rol) throw new BadRequestException('No est? configurado el rol CLIENTE.');

    const usuario = await this.prisma.db.orm.public.Usuario.create({
      rolId: rol.id,
      nombre: nombre.slice(0, 120) as Varchar<120>,
      email: null,
      nombreUsuario: `invitacion_${randomBytes(16).toString('hex')}` as Varchar<80>,
      passwordHash: (await argon2.hash(randomBytes(32).toString('hex'))) as Varchar<255>,
      activo: false,
      creadoEn: Temporal.Now.instant(),
    });
    await this.prisma.db.orm.public.UsuarioCliente.create({
      usuarioId: usuario.id,
      clienteId,
      esPrincipal: true,
    });
    return usuario;
  }

  /** Firma un token de activación válido por 24 horas y arma la URL del frontend. El enlace contiene una credencial temporal. */
  private async generarEnlaceActivacion(usuarioId: bigint) {
    const token = await this.jwtService.signAsync(
      { sub: usuarioId.toString(), purpose: 'set-client-password' },
      { expiresIn: '24h' },
    );
    const frontendUrl = process.env['FRONTEND_URL'] || 'http://localhost:3000';
    return `${frontendUrl}/activar-cuenta?token=${encodeURIComponent(token)}`;
  }

  /** Selecciona los campos que se guardan en Cliente, separándolos de las opciones de acceso al portal. */
  private async tratarDuplicado<T>(operation: () => PromiseLike<T>): Promise<T> {
    try { return await operation() } catch (error) {
      let cause: unknown = error
      for (let depth = 0; depth < 5 && cause && typeof cause === 'object'; depth++) {
        if ('code' in cause && cause.code === '23505') throw new ConflictException('Ya existe un cliente con ese RUT.')
        cause = 'cause' in cause ? cause.cause : null
      }
      throw error
    }
  }

  private clienteData(datos: CreateClienteDto) {
    if (!datos || !formatoRutValido(datos.rut)) throw new BadRequestException(RUT_MENSAJE)
    const texto = (value: unknown, field: string, max: number, required = false) => {
      if (value === undefined || value === null) {
        if (required) throw new BadRequestException(`${field} es obligatorio.`)
        return undefined
      }
      if (typeof value !== 'string' || value.trim().length > max || (required && !value.trim()))
        throw new BadRequestException(`${field} inválido.`)
      return value.trim()
    }
    if (!['Empresa', 'Persona'].includes(datos.tipoCliente)) throw new BadRequestException('Tipo de cliente inválido.')
    if (!['Activo', 'Inactivo', 'Pendiente'].includes(datos.estado)) throw new BadRequestException('Estado de cliente inválido.')
    const email = texto(datos.emailContacto, 'Correo de contacto', 150)
    if (email && !isEmail(email)) throw new BadRequestException('Correo de contacto inválido.')
    return {
      tipoCliente: datos.tipoCliente,
      rut: datos.rut.trim().toUpperCase(),
      nombreRazonSocial: texto(datos.nombreRazonSocial, 'Nombre o razón social', 180, true),
      contactoPrincipal: texto(datos.contactoPrincipal, 'Contacto principal', 120),
      emailContacto: email,
      telefono: texto(datos.telefono, 'Teléfono', 30),
      direccion: texto(datos.direccion, 'Dirección', 250),
      estado: datos.estado,
    } as any
  }

  /** Convierte el ID a texto para transportarlo en JSON sin perder precisión numérica. */
  private serializarCliente(cliente: any) {
    return { ...cliente, id: String(cliente.id) };
  }

  /** Lista clientes por ID descendente y busca por nombre o RUT sin duplicar coincidencias. */
  async obtenerClientes(buscar?: string) {
    const textoBusqueda = buscar?.trim();
    const baseQuery = this.prisma.db.orm.public.Cliente.orderBy((cliente) =>
      cliente.id.desc(),
    );

    if (!textoBusqueda) {
      const clientes = await baseQuery.all();
      return clientes.map((cliente) => ({ ...cliente, id: String(cliente.id) }));
    }

    const porNombre = await baseQuery
      .where((cliente) => cliente.nombreRazonSocial.ilike(`%${textoBusqueda}%`))
      .all();
    const porRut = await baseQuery
      .where((cliente) => cliente.rut.ilike(`%${textoBusqueda}%`))
      .all();
    const clientesUnicos = new Map<string, any>();
    for (const cliente of [...porNombre, ...porRut]) {
      clientesUnicos.set(String(cliente.id), cliente);
    }
    return [...clientesUnicos.values()]
      .sort((a, b) => Number(b.id) - Number(a.id))
      .map((cliente) => ({ ...cliente, id: String(cliente.id) }));
  }

  /** Busca la ficha por ID y devuelve 404 si no existe. */
  async obtenerCliente(id: string) {
    const cliente = await this.prisma.db.orm.public.Cliente.where({
      id: parseId(id, 'clienteId'),
    }).first();
    if (!cliente) throw new NotFoundException('Cliente no encontrado.');
    return cliente;
  }
}
