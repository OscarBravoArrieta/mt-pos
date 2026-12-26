import { BadRequestException, Injectable } from '@nestjs/common';
import {
  TenantPrismaService,
  type TenantPrismaClient,
} from '@mt-pos/backend-tenancy';
import {
  SYNC_PULL_DEFAULT_LIMIT,
  SYNC_PULL_MAX_LIMIT,
  type NumberingRangeData,
  type PaymentMethodData,
  type ProductVariantData,
  type SyncChange,
  type SyncEntity,
  type SyncPullRequest,
  type SyncPullResponse,
  type TaxRateSyncData,
  type TerminalData,
} from '@mt-pos/shared-contracts';

/** Fecha AAAA-MM-DD en hora de Colombia (como guarda la caja sus rangos). */
const colombiaDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Bogota',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const ENTITIES: ReadonlySet<string> = new Set<SyncEntity>([
  'Terminal',
  'ProductVariant',
  'PaymentMethod',
  'NumberingRange',
  'TaxRate',
]);

type OwnedRange = NumberingRangeData & { readonly terminalId: string | null };

interface Loaded {
  readonly Terminal: Map<string, TerminalData>;
  readonly ProductVariant: Map<string, ProductVariantData>;
  readonly PaymentMethod: Map<string, PaymentMethodData>;
  readonly NumberingRange: Map<string, OwnedRange>;
  readonly TaxRate: Map<string, TaxRateSyncData>;
}

/**
 * Cambios de datos maestros para una caja (docs/arquitectura.md §2).
 *
 * Lee la bitácora (`ChangeLog`, la escriben triggers de Postgres) desde la
 * versión que pide la caja: lo global y lo de su sucursal. Por cada entidad
 * devuelve la fila vigente, una sola vez por página, en orden de versión. Las
 * terminales y los rangos de otras cajas de la sucursal se omiten.
 *
 * No modifica nada: una página repetida da el mismo resultado.
 */
@Injectable()
export class SyncPullService {
  constructor(private readonly tenantPrisma: TenantPrismaService) {}

  async pull(request: SyncPullRequest): Promise<SyncPullResponse> {
    const since = parseVersion(request.sinceVersion);
    const limit = Math.min(
      Math.max(Math.trunc(request.limit ?? SYNC_PULL_DEFAULT_LIMIT), 1),
      SYNC_PULL_MAX_LIMIT,
    );
    const prisma = await this.tenantPrisma.client();
    const terminal = await prisma.terminal.findUnique({
      where: { id: request.terminalId },
      select: { branchId: true },
    });
    const serverTime = new Date().toISOString();
    if (!terminal) {
      // Una caja emparejada siempre tiene su terminal; si no, nada que enviar.
      return {
        serverTime,
        toVersion: since.toString(),
        hasMore: false,
        changes: [],
      };
    }

    const rows = await prisma.changeLog.findMany({
      where: {
        version: { gt: since },
        OR: [{ branchId: null }, { branchId: terminal.branchId }],
      },
      orderBy: { version: 'asc' },
      take: limit,
      select: { version: true, entity: true, entityId: true },
    });

    // La última versión de cada entidad en la página.
    const latest = new Map<
      string,
      { version: bigint; entity: SyncEntity; id: string }
    >();
    for (const row of rows) {
      if (!ENTITIES.has(row.entity)) continue;
      const entity = row.entity as SyncEntity;
      if (entity === 'Terminal' && row.entityId !== request.terminalId)
        continue;
      latest.set(`${entity}:${row.entityId}`, {
        version: row.version,
        entity,
        id: row.entityId,
      });
    }
    const loaded = await this.load(prisma, [...latest.values()]);

    const ordered = [...latest.values()].sort((a, b) =>
      a.version < b.version ? -1 : a.version > b.version ? 1 : 0,
    );
    const changes = ordered.map(({ version, entity, id }) =>
      toChange(loaded, version.toString(), entity, id, request.terminalId),
    );

    const last = rows.at(-1);
    return {
      serverTime,
      toVersion: (last?.version ?? since).toString(),
      hasMore: rows.length === limit,
      changes,
    };
  }

  private async load(
    prisma: TenantPrismaClient,
    wanted: readonly { entity: SyncEntity; id: string }[],
  ): Promise<Loaded> {
    const ids = (entity: SyncEntity) =>
      wanted.filter((w) => w.entity === entity).map((w) => w.id);
    const [terminals, variants, methods, ranges, rates] = await Promise.all([
      prisma.terminal.findMany({ where: { id: { in: ids('Terminal') } } }),
      prisma.productVariant.findMany({
        where: { id: { in: ids('ProductVariant') } },
        include: {
          product: {
            select: {
              active: true,
              deletedAt: true,
              isSellable: true,
              priceIncludesTax: true,
              taxes: {
                select: { taxId: true, rateId: true },
                orderBy: { taxId: 'asc' },
              },
            },
          },
        },
      }),
      prisma.paymentMethod.findMany({
        where: { id: { in: ids('PaymentMethod') } },
      }),
      prisma.numberingRange.findMany({
        where: { id: { in: ids('NumberingRange') } },
      }),
      prisma.taxRate.findMany({
        where: { id: { in: ids('TaxRate') } },
        include: {
          tax: {
            select: {
              code: true,
              kind: true,
              dianTaxCode: true,
              deletedAt: true,
            },
          },
        },
      }),
    ]);

    return {
      Terminal: new Map(
        terminals.map((t) => [
          t.id,
          {
            branchId: t.branchId,
            warehouseId: t.warehouseId,
            active: t.active && !t.deletedAt,
          },
        ]),
      ),
      ProductVariant: new Map(
        variants.map((v) => [
          v.id,
          {
            sku: v.sku,
            name: v.name,
            price: v.price.toFixed(2),
            priceIncludesTax: v.product.priceIncludesTax,
            active:
              v.active &&
              !v.deletedAt &&
              v.product.active &&
              !v.product.deletedAt &&
              v.product.isSellable,
            taxes: v.product.taxes.map((t) => ({
              taxId: t.taxId,
              rateId: t.rateId,
            })),
          },
        ]),
      ),
      PaymentMethod: new Map(
        methods.map((m) => [
          m.id,
          {
            code: m.code,
            name: m.name,
            type: m.type,
            allowsChange: m.allowsChange,
            active: m.active && !m.deletedAt,
          },
        ]),
      ),
      NumberingRange: new Map(
        ranges.map((r) => [
          r.id,
          {
            terminalId: r.terminalId,
            documentType: r.documentType,
            prefix: r.prefix,
            rangeFrom: r.rangeFrom,
            rangeTo: r.rangeTo,
            nextNumber: r.nextNumber,
            validFrom: colombiaDate.format(r.validFrom),
            validTo: colombiaDate.format(r.validTo),
            active: r.active,
          },
        ]),
      ),
      TaxRate: new Map(
        rates.map((r) => [
          r.id,
          {
            taxId: r.taxId,
            taxCode: r.tax.code,
            kind: r.tax.kind,
            dianTaxCode: r.tax.dianTaxCode,
            name: r.name,
            calculation: r.calculation,
            // Decimal(9,4) y (18,4): el texto conserva la escala de la base.
            rate: r.rate?.toFixed(4) ?? null,
            amountPerUnit: r.amountPerUnit?.toFixed(4) ?? null,
            unitBasis: r.unitBasis,
            seriesCode: r.seriesCode,
            validFrom: r.validFrom.toISOString(),
            validTo: r.validTo?.toISOString() ?? null,
            active: !r.deletedAt && !r.tax.deletedAt,
          },
        ]),
      ),
    };
  }
}

/**
 * Cambio para la caja. Un rango de otra terminal (o que pasó a otra) llega
 * sin datos: si la caja lo tenía, lo desactiva; nunca ve rangos ajenos.
 */
function toChange(
  loaded: Loaded,
  version: string,
  entity: SyncEntity,
  entityId: string,
  terminalId: string,
): SyncChange {
  switch (entity) {
    case 'Terminal':
      return {
        version,
        entity,
        entityId,
        data: loaded.Terminal.get(entityId) ?? null,
      };
    case 'ProductVariant':
      return {
        version,
        entity,
        entityId,
        data: loaded.ProductVariant.get(entityId) ?? null,
      };
    case 'PaymentMethod':
      return {
        version,
        entity,
        entityId,
        data: loaded.PaymentMethod.get(entityId) ?? null,
      };
    case 'TaxRate':
      return {
        version,
        entity,
        entityId,
        data: loaded.TaxRate.get(entityId) ?? null,
      };
    case 'NumberingRange': {
      const range = loaded.NumberingRange.get(entityId);
      if (!range || range.terminalId !== terminalId) {
        return { version, entity, entityId, data: null };
      }
      return {
        version,
        entity,
        entityId,
        data: {
          documentType: range.documentType,
          prefix: range.prefix,
          rangeFrom: range.rangeFrom,
          rangeTo: range.rangeTo,
          nextNumber: range.nextNumber,
          validFrom: range.validFrom,
          validTo: range.validTo,
          active: range.active,
        },
      };
    }
  }
}

function parseVersion(raw: string): bigint {
  if (!/^\d{1,19}$/.test(raw)) {
    throw new BadRequestException('sinceVersion inválida');
  }
  return BigInt(raw);
}
