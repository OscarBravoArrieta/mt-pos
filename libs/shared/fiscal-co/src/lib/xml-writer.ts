/**
 * Serializador XML mínimo y determinista para los documentos de la DIAN.
 * Corre igual en la caja y en el backend: no usa el DOM del navegador ni
 * librerías de Node. Salida compacta (sin sangría): el proveedor firma el
 * documento tal como sale de aquí.
 */
import { FiscalError } from './fiscal-error';

export interface XmlElement {
  readonly name: string;
  readonly attrs?: Readonly<Record<string, string>>;
  /** Texto (se escapa) o hijos. Sin contenido: `<x/>`. */
  readonly content?: string | readonly (XmlElement | null | undefined)[];
}

/** Atajo para construir elementos; los hijos `null`/`undefined` se omiten. */
export function el(
  name: string,
  attrs: Readonly<Record<string, string>> | null,
  content?: string | readonly (XmlElement | null | undefined)[],
): XmlElement {
  return { name, attrs: attrs ?? undefined, content };
}

export function serializeXml(root: XmlElement): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="no"?>${write(root)}`;
}

function write(node: XmlElement): string {
  const attrs = Object.entries(node.attrs ?? {})
    .map(([key, value]) => ` ${key}="${escapeXml(value, true)}"`)
    .join('');
  const { content } = node;
  if (content === undefined) return `<${node.name}${attrs}/>`;
  const inner =
    typeof content === 'string'
      ? escapeXml(content, false)
      : content
          .filter((child): child is XmlElement => child != null)
          .map(write)
          .join('');
  return `<${node.name}${attrs}>${inner}</${node.name}>`;
}

// XML 1.0 no admite caracteres de control salvo tab, salto de línea y retorno.
const INVALID_XML_CHARS =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/;

function escapeXml(value: string, attribute: boolean): string {
  if (INVALID_XML_CHARS.test(value)) {
    // No repite el valor: puede ser un dato personal del comprador.
    throw new FiscalError(
      'INVALID_TEXT',
      'Un texto del documento tiene caracteres de control que XML no admite',
    );
  }
  const escaped = value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return attribute ? escaped.replace(/"/g, '&quot;') : escaped;
}
