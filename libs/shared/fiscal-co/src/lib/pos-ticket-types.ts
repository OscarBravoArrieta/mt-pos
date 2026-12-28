/**
 * Datos de entrada del tiquete POS electrónico (documento equivalente,
 * `InvoiceTypeCode` 20). Anexo Técnico de documento equivalente electrónico
 * v1.0, §8.2. Diseño y decisiones: `docs/specs/fiscal.md`.
 *
 * Los montos son strings decimales que entrega el motor de impuestos (nunca
 * `number`). La librería no calcula impuestos: valida que los montos cumplan
 * las reglas de la DIAN y arma el XML.
 */
import type { DianEnvironment } from './cude';

export interface PosTicketDocument {
  readonly environment: DianEnvironment;
  /**
   * Instante de emisión. `IssueDate` e `IssueTime` salen solo de
   * `toColombiaIssueDateTime`, igual que en el CUDE.
   */
  readonly issuedAt: Date;
  /** Consecutivo dentro del rango, sin prefijo (`cbc:ID` = prefijo + número). */
  readonly number: string;
  readonly numbering: PosNumbering;
  readonly software: PosSoftware;
  readonly issuer: PosIssuer;
  /** Ausente: consumidor final (`222222222222`, §8.2). */
  readonly buyer?: PosBuyer;
  readonly cashRegister: PosCashRegister;
  /** Medios de pago (`PaymentMeans`, 1..N). Siempre de contado. */
  readonly payments: readonly PosPayment[];
  /** Una o más líneas; el ID de línea y `LineCountNumeric` los pone la librería. */
  readonly lines: readonly PosLine[];
  /** Resumen por tributo y tarifa (el `taxSummary` del motor de impuestos). */
  readonly taxSubtotals: readonly PosTaxSubtotal[];
  readonly totals: PosTotals;
  /** `cbc:Note`, texto libre (0..N, hasta 500 caracteres cada una). */
  readonly notes?: readonly string[];
}

/** Resolución de numeración de la terminal (`sts:InvoiceControl`). */
export interface PosNumbering {
  /** Número de la resolución (`sts:InvoiceAuthorization`), solo dígitos. */
  readonly authorizationNumber: string;
  /** Vigencia de la resolución, `AAAA-MM-DD`. */
  readonly startDate: string;
  readonly endDate: string;
  /** Prefijo del rango, 0 a 4 caracteres alfanuméricos ('' = sin prefijo). */
  readonly prefix: string;
  /** Rango autorizado, solo dígitos. */
  readonly from: string;
  readonly to: string;
}

export interface PosSoftware {
  /** NIT del proveedor tecnológico, sin DV (el DV se calcula). */
  readonly providerNit: string;
  /** Identificador del software asignado por la DIAN. */
  readonly softwareId: string;
  /** Extensión `FabricanteSoftware` (obligatoria en el POS). */
  readonly manufacturer: {
    /** Nombres y apellidos del fabricante del software. */
    readonly name: string;
    /** Razón social del fabricante (opcional). */
    readonly companyName?: string;
    readonly softwareName: string;
  };
}

/** Dirección en Colombia con códigos DANE (§16.15.2 y §16.15.3). */
export interface PosAddress {
  /** Código DANE del municipio, 5 dígitos. */
  readonly municipalityCode: string;
  readonly cityName: string;
  /** Código DANE del departamento, 2 dígitos. */
  readonly departmentCode: string;
  readonly departmentName: string;
  /** Dirección sin ciudad ni departamento. */
  readonly addressLine: string;
  /** Código postal, 6 dígitos (opcional). */
  readonly postalZone?: string;
}

/** `cbc:AdditionalAccountID` (§16.5.3). */
export type PersonType = 'legal' | 'natural';

/** Tributo del grupo `PartyTaxScheme` (§16.5.5). */
export type PartyTaxSchemeCode = '01' | '04' | 'ZA' | 'ZZ';

/** Responsabilidades fiscales, `cbc:TaxLevelCode` (§16.5.4.1). */
export type TaxLevelCode = 'O-13' | 'O-15' | 'O-23' | 'O-47' | 'R-99-PN';

export interface PosIssuer {
  /** NIT sin DV (el DV se calcula). */
  readonly nit: string;
  readonly personType: PersonType;
  /** Nombre o razón social registrado en el RUT. */
  readonly legalName: string;
  /** Nombre comercial, si se imprime en el tiquete. */
  readonly tradeName?: string;
  readonly taxLevelCodes: readonly TaxLevelCode[];
  readonly taxScheme: PartyTaxSchemeCode;
  /** Lugar de expedición (la sucursal). */
  readonly physicalAddress: PosAddress;
  /** Dirección fiscal del RUT. */
  readonly fiscalAddress: PosAddress;
  /** Matrícula mercantil (opcional). */
  readonly commercialRegistration?: string;
  readonly email?: string;
}

/**
 * Tipo de documento del comprador (§16.5.1). El número es siempre numérico de
 * 1 a 13 dígitos (§8.2): un pasaporte alfanumérico se rechaza en la caja.
 */
export type BuyerIdType =
  '11' | '12' | '13' | '21' | '22' | '31' | '41' | '42' | '47' | '48' | '91';

export interface PosBuyer {
  readonly idType: BuyerIdType;
  /** Solo dígitos, sin DV (si es NIT, el DV se calcula). */
  readonly id: string;
  readonly name: string;
  readonly personType: PersonType;
  /** Por defecto `ZZ` (no aplica). */
  readonly taxScheme?: PartyTaxSchemeCode;
  readonly email?: string;
}

/** Extensión `InformacionCajaVenta` (§8.2.1.2). */
export interface PosCashRegister {
  /** Placa de inventario de la caja. */
  readonly plate: string;
  /** Ubicación de la caja en el almacén. */
  readonly location: string;
  /** Nombres y apellidos del cajero o vendedor. */
  readonly cashier: string;
  /** Tipo de caja. */
  readonly type: string;
  /** Código de la venta. */
  readonly saleCode: string;
}

export interface PosPayment {
  /** `cbc:PaymentMeansCode` (§16.8.2): 10 efectivo, 48 crédito, 49 débito... */
  readonly meansCode: string;
}

export interface PosLine {
  /** Cantidad, hasta 4 decimales. */
  readonly quantity: string;
  /** Unidad (§16.14): `94` unidad, `KGM` kilogramo... */
  readonly unitCode: string;
  readonly description: string;
  /**
   * Código interno del producto (`SellersItemIdentification`). Obligatorio si
   * no hay `gtin`: cada línea necesita un código estándar (DEAZ09).
   */
  readonly sellerCode?: string;
  /** Código de barras GTIN (`StandardItemIdentification`, esquema 010). */
  readonly gtin?: string;
  /** Precio unitario sin impuestos (`PriceAmount`), hasta 6 decimales. */
  readonly unitPrice: string;
  /** Valor de la línea sin impuestos, después del descuento. */
  readonly lineExtensionAmount: string;
  /** Descuento que afecta la base gravable (`AllowanceCharge` de la línea). */
  readonly discount?: PosLineDiscount;
  /** Impuestos de la línea. Excluido: sin impuestos. */
  readonly taxes: readonly PosLineTax[];
}

export interface PosLineDiscount {
  readonly amount: string;
  /** Valor sobre el que se calcula el descuento. */
  readonly baseAmount: string;
  /** Porcentaje 0 a 100, hasta 2 decimales. */
  readonly percent: string;
  readonly reason?: string;
}

/**
 * Tributos soportados en esta versión (§16.5.2): 01 IVA, 04 INC y 35 ICUI
 * por porcentaje; 22 INC bolsas por unidad. Los demás se rechazan con
 * `UNSUPPORTED_TAX` hasta que se diseñen (ver `docs/specs/fiscal.md`).
 */
export type PosLineTax = PosPercentTax | PosPerUnitTax;

export interface PosPercentTax {
  readonly kind: 'percent';
  readonly schemeId: string;
  /** Tarifa, p. ej. `19.00`. */
  readonly percent: string;
  readonly taxableAmount: string;
  readonly taxAmount: string;
}

export interface PosPerUnitTax {
  readonly kind: 'perUnit';
  readonly schemeId: string;
  /** Valor del tributo por unidad. */
  readonly perUnitAmount: string;
  /** Unidad base del tributo, p. ej. 1 unidad (`94`). */
  readonly baseUnitMeasure: {
    readonly quantity: string;
    readonly unitCode: string;
  };
  /** Unidades gravadas. El XML las informa en el resumen, no en la línea. */
  readonly taxableAmount: string;
  readonly taxAmount: string;
}

/** Fila del resumen por tributo y tarifa del documento. */
export type PosTaxSubtotal = PosLineTax;

export interface PosTotals {
  /** Suma de las líneas sin impuestos (`LineExtensionAmount`). */
  readonly lineExtensionAmount: string;
  /** Base imponible (`TaxExclusiveAmount`, regla DEAU04). */
  readonly taxExclusiveAmount: string;
  /** Valor bruto más tributos (`TaxInclusiveAmount`). */
  readonly taxInclusiveAmount: string;
  /** Valor a pagar (`PayableAmount`). */
  readonly payableAmount: string;
}
