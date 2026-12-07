/**
 * Maquetación en ancho fijo (caracteres por línea con fuente A). Cuenta
 * caracteres, no bytes: cada carácter de la página de códigos ocupa una celda.
 */

/**
 * Parte el texto en líneas de `width`, por palabras; corta palabras más
 * largas. La sangría inicial se conserva en todas las líneas.
 */
export function wrap(text: string, width: number): string[] {
  // Un ancho menor que 1 dejaría el ciclo sin avanzar (perfiles de la base local).
  if (!Number.isInteger(width) || width < 1) {
    throw new RangeError(`Ancho de línea inválido: ${width}`);
  }
  const indent = /^ */.exec(text)?.[0] ?? '';
  if (indent && indent.length < width) {
    return wrapWords(text.slice(indent.length), width - indent.length).map(
      (line) => indent + line,
    );
  }
  return wrapWords(text, width);
}

function wrapWords(text: string, width: number): string[] {
  const lines: string[] = [];
  let current = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let rest = word;
    while ([...rest].length > width) {
      if (current) {
        lines.push(current);
        current = '';
      }
      const chars = [...rest];
      lines.push(chars.slice(0, width).join(''));
      rest = chars.slice(width).join('');
    }
    if (!rest) continue;
    const candidate = current ? `${current} ${rest}` : rest;
    if ([...candidate].length <= width) {
      current = candidate;
    } else {
      lines.push(current);
      current = rest;
    }
  }
  if (current || !lines.length) lines.push(current);
  return lines;
}

/**
 * Texto a la izquierda y valor a la derecha en la misma línea. Si no caben,
 * el texto se parte y el valor queda alineado a la derecha en la última línea.
 */
export function columns(left: string, right: string, width: number): string[] {
  const rightLength = [...right].length;
  const lines = wrap(left, width);
  const last = lines[lines.length - 1];
  const gap = width - [...last].length - rightLength;
  if (gap >= 1) {
    lines[lines.length - 1] = last + ' '.repeat(gap) + right;
  } else if (rightLength <= width) {
    lines.push(' '.repeat(width - rightLength) + right);
  } else {
    // Un valor más ancho que la línea también se parte: nunca se desborda.
    lines.push(...wrap(right, width).map((l) => l.padStart(width)));
  }
  return lines;
}

export function separator(width: number, char = '-'): string {
  return char.repeat(width);
}
