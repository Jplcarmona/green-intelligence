import { canAccess } from './auth.mjs';

const bogotaDate = new Intl.DateTimeFormat('en-CA',{
  timeZone:'America/Bogota',year:'numeric',month:'2-digit',day:'2-digit',
});

export const decisionDate = entry => entry.decidedAt ? bogotaDate.format(new Date(entry.decidedAt)) : '';

export function visibleOverview({summary,trend,recentSales},actor) {
  const mayRead = resource => canAccess(actor,resource);
  const sales = mayRead('sales');
  const purchases = mayRead('purchases');
  const stock = mayRead('stock');
  const amounts = [...(sales ? ['salesCop','salesUsd','salesMissingTrm'] : []),
    ...(purchases ? ['purchasesCop','purchasesUsd','purchasesMissingTrm'] : [])];
  const estimates = sales && purchases
    ? ['costOfSalesCop','costOfSalesUsd','grossProfitCop','grossProfitUsd','salesWithoutCost','estimateMissingTrm'] : [];
  const keys = ['month','asOf','periodStart',...amounts,
    ...(sales ? ['salesCount','voidedSalesCount'] : []),
    ...(purchases ? ['purchasesCount','voidedPurchasesCount'] : []),
    ...(sales && mayRead('clients') ? ['activeClients','coldClients','frequentClients'] : []),
    ...(stock ? ['shortageProducts','availableProducts'] : []),
    ...(stock && mayRead('suggestions') ? ['stockAlerts'] : []),
  ];
  const pick = (row,fields) => Object.fromEntries(fields.filter(key => Object.hasOwn(row,key)).map(key => [key,row[key]]));
  return {
    summary:pick(summary,keys),
    trend:trend.map(row => pick(row,['month',...amounts,...estimates])),
    ...(sales ? { recentSales:(recentSales ?? []).map(({clientName,productName,...row}) => ({
      ...row,...(mayRead('clients') ? {clientName} : {}),...(mayRead('products') ? {productName} : {}),
    })) } : {}),
  };
}

export function areaReports(result,state,actor) {
  const { summary,reportDetails } = result;
  const mayRead = resource => canAccess(actor,resource);
  const sales = mayRead('sales');
  const purchases = mayRead('purchases');
  const clients = sales && mayRead('clients');
  const products = mayRead('products');
  const stock = products && mayRead('stock');
  const followUp = clients && mayRead('follow-up');
  const suggestions = clients && stock && mayRead('suggestions');
  const areas = {};
  if (sales) {
    const { byClient,byCity,byProduct,byClientUsd,byCityUsd,byProductUsd,averageCop,averageUsd,missingTrm } = reportDetails.sales;
    areas.commercial = {
      averageCop,averageUsd,missingTrm,
      ...(clients ? { buyers:summary.activeClients,byClient,byCity,byClientUsd,byCityUsd,profiles:reportDetails.clients,
        thresholds:{frequentMin:result.settings.frequentMin,coldDays:result.settings.coldDays} } : {}),
      ...(products ? { byProduct,byProductUsd } : {}),
    };
    if (followUp) {
      const names = new Map(state.clients.map(item => [item.id,item.name]));
      areas.commercial.followUp = { count:result.followUp.length,
        clients:result.followUp.slice(0,10).map(({clientId,lastPurchase,daysSince,reason}) => ({
          id:clientId,label:names.get(clientId) ?? clientId,lastPurchase,daysSince,reason,
        })),
      };
    }
  }
  const financeSales = sales && (actor.role === 'finance' || (mayRead('rates') && actor.role !== 'commercial'));
  if (purchases || financeSales) {
    areas.finance = [
      ...(sales ? [{ kind:'sales',amountCop:summary.salesCop,amountUsd:summary.salesUsd,count:summary.salesCount,
        ...financialDetail(reportDetails.sales,mayRead('rates')) }] : []),
      ...(purchases ? [{ kind:'purchases',amountCop:summary.purchasesCop,amountUsd:summary.purchasesUsd,count:summary.purchasesCount,
        ...financialDetail(reportDetails.purchases,mayRead('rates')) }] : []),
    ];
  }
  if (stock || purchases || suggestions) {
    areas.operations = {
      ...(stock ? { inventory:reportDetails.inventory } : {}),
      ...(purchases ? { suppliers:reportDetails.purchases.bySupplier, suppliersUsd:reportDetails.purchases.bySupplierUsd } : {}),
    };
    if (suggestions) {
      const pending = result.suggestions.filter(row => row.status === 'suggested');
      const decisions = result.suggestions.filter(row => {
        const date = decisionDate(row);
        return summary.periodStart <= date && date <= summary.asOf;
      });
      areas.operations.suggestions = {
        pending:pending.length,
        insufficient:pending.filter(row => row.stockStatus === 'insufficient').length,
        unknownStock:pending.filter(row => row.stockStatus === 'unknown').length,
        confirmed:decisions.filter(row => row.status === 'confirmed').length,
        dismissed:decisions.filter(row => row.status === 'dismissed').length,
      };
    }
  }
  return {
    ...visibleOverview(result,actor),source:result.source,areas,
  };
}

function financialDetail({averageCop,averageUsd,missingTrm,byCurrency,byCurrencyUsd,trm},ratesAllowed) {
  return { averageCop,averageUsd,missingTrm,byCurrency,byCurrencyUsd,...(ratesAllowed ? {trm} : {}) };
}
