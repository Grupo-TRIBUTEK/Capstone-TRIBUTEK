import { BadRequestException } from '@nestjs/common'

/** Contrasta firmas conocidas sin restringir los demás formatos documentales. */
export function validarFirmaDeclarada(file: { originalname: string, mimetype: string, buffer: Buffer }) {
  const extension = file.originalname.split('.').at(-1)?.toLowerCase()
  const signatures = [
    { mime: 'application/pdf', extensions: ['pdf'], valid: file.buffer.subarray(0, 5).toString() === '%PDF-' },
    { mime: 'image/png', extensions: ['png'], valid: file.buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) },
    { mime: 'image/jpeg', extensions: ['jpg', 'jpeg'], valid: file.buffer[0] === 255 && file.buffer[1] === 216 && file.buffer[2] === 255 },
  ]
  for (const signature of signatures) {
    if ((file.mimetype === signature.mime || signature.extensions.includes(extension || '')) && !signature.valid)
      throw new BadRequestException('El contenido del archivo no corresponde a su formato declarado.')
  }
}
