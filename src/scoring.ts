import type { NormalizedProduct } from "./parser";

export type ProductMetrics = {
  sold: number;
  conversionRate: number;
  estimatedAdCostEuro: number;
  estimatedCpaEuro: number | null;
  estimatedRevenueDzd: number;
  hotScore: number;
};

export function calculateMetrics(product: NormalizedProduct, dailySoldVelocity = 0): ProductMetrics {
  const sold = product.qty < 0 ? Math.abs(product.qty) : Math.max(0, product.sold ?? 0);
  const visits = Math.max(0, product.visits);
  const price = Math.max(0, product.price);
  const conversionRate = visits > 0 ? sold / visits : 0;
  const estimatedAdCostEuro = visits * 0.04;
  const estimatedCpaEuro = sold > 0 ? estimatedAdCostEuro / sold : null;
  const estimatedRevenueDzd = sold * price;

  const soldScore = cap01(Math.log10(sold + 1) / 3);
  const conversionScore = cap01(conversionRate / 0.08);
  const visitsScore = cap01(Math.log10(visits + 1) / 4);
  const velocityScore = cap01(dailySoldVelocity / 25);

  const hotScore = Math.round(
    (soldScore * 0.35 + conversionScore * 0.3 + visitsScore * 0.2 + velocityScore * 0.15) * 100
  );

  return {
    sold,
    conversionRate,
    estimatedAdCostEuro,
    estimatedCpaEuro,
    estimatedRevenueDzd,
    hotScore
  };
}

function cap01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}
