/**
 * The go-live readiness agent's pure rules (DECISIONS.md ADR-283): the
 * set-up steps a new organization goes through before it runs on the app,
 * in order, each done when its data is there, with where to do it — mostly
 * an upload template with directions (ADR-272).
 */

export const GO_LIVE_STEPS = [
  "BRANCHES",
  "WAREHOUSES",
  "PRODUCTS",
  "SUPPLIERS",
  "SUPPLIER_PRICES",
  "OPENING_STOCK",
  "RECIPES",
  "MENU",
  "STOCK_LEVELS",
  "EMPLOYEES",
  "FOOD_SAFETY",
  "BUSINESS_CUSTOMERS",
] as const;
export type GoLiveStep = (typeof GO_LIVE_STEPS)[number];

/** Where each step is done: an import form or a page. */
export const GO_LIVE_LINKS: Record<GoLiveStep, string> = {
  BRANCHES: "branches/new",
  WAREHOUSES: "catalog/import#warehouses",
  PRODUCTS: "catalog/import#products",
  SUPPLIERS: "catalog/import#suppliers",
  SUPPLIER_PRICES: "catalog/import#prices",
  OPENING_STOCK: "catalog/import#opening",
  RECIPES: "catalog/import#recipes",
  MENU: "catalog/import#menu",
  STOCK_LEVELS: "catalog/import#levels",
  EMPLOYEES: "catalog/import#employees",
  FOOD_SAFETY: "food-safety/checkpoints",
  BUSINESS_CUSTOMERS: "catalog/import#customers",
};

/** Bought products with a supplier price, from this share, count as priced. */
export const PRICED_SHARE = 0.8;

export interface GoLiveFacts {
  branches: number;
  warehouses: number;
  products: number;
  boughtProducts: number;
  pricedBoughtProducts: number;
  suppliers: number;
  stockedProducts: number;
  activeDishes: number;
  pricedMenuItems: number;
  reorderRules: number;
  employees: number;
  checkpoints: number;
  businessCustomers: number;
}

export interface GoLiveSettings {
  checkEmployees: boolean;
  checkFoodSafety: boolean;
  checkBusinessCustomers: boolean;
}

export interface GoLiveStepState {
  step: GoLiveStep;
  done: boolean;
  /** What there is now, for the step's message. */
  count: number;
  link: string;
}

/** The steps that apply, each done or not, in order. */
export function goLiveSteps(f: GoLiveFacts, s: GoLiveSettings): GoLiveStepState[] {
  const pricedShare = f.boughtProducts === 0 ? 0 : f.pricedBoughtProducts / f.boughtProducts;
  const state: Record<GoLiveStep, { done: boolean; count: number } | null> = {
    BRANCHES: { done: f.branches > 0, count: f.branches },
    WAREHOUSES: { done: f.warehouses > 0, count: f.warehouses },
    PRODUCTS: { done: f.products > 0, count: f.products },
    SUPPLIERS: { done: f.suppliers > 0, count: f.suppliers },
    // Nothing bought yet: priced once there are bought products, most of them priced.
    SUPPLIER_PRICES: {
      done: f.boughtProducts > 0 && pricedShare >= PRICED_SHARE,
      count: Math.round(pricedShare * 100),
    },
    OPENING_STOCK: { done: f.stockedProducts > 0, count: f.stockedProducts },
    RECIPES: { done: f.activeDishes > 0, count: f.activeDishes },
    MENU: { done: f.pricedMenuItems > 0, count: f.pricedMenuItems },
    STOCK_LEVELS: { done: f.reorderRules > 0, count: f.reorderRules },
    EMPLOYEES: s.checkEmployees ? { done: f.employees > 0, count: f.employees } : null,
    FOOD_SAFETY: s.checkFoodSafety ? { done: f.checkpoints > 0, count: f.checkpoints } : null,
    BUSINESS_CUSTOMERS: s.checkBusinessCustomers
      ? { done: f.businessCustomers > 0, count: f.businessCustomers }
      : null,
  };
  return GO_LIVE_STEPS.flatMap((step) => {
    const st = state[step];
    return st ? [{ step, ...st, link: GO_LIVE_LINKS[step] }] : [];
  });
}

const STEP_TEXT: Record<GoLiveStep, { en: string; ar: string }> = {
  BRANCHES: {
    en: "Add your branches (Branches → New).",
    ar: "أضف فروعك (الفروع ← جديد).",
  },
  WAREHOUSES: {
    en: "Add the warehouses and their storage locations with the upload templates on Catalog → Import.",
    ar: "أضف المستودعات ومواقع التخزين بقوالب الرفع في الدليل ← الاستيراد.",
  },
  PRODUCTS: {
    en: "Import your products with the products template (Catalog → Import).",
    ar: "استورد منتجاتك بقالب المنتجات (الدليل ← الاستيراد).",
  },
  SUPPLIERS: {
    en: "Import your suppliers with the suppliers template (Catalog → Import).",
    ar: "استورد مورديك بقالب الموردين (الدليل ← الاستيراد).",
  },
  SUPPLIER_PRICES: {
    en: "Import your suppliers' price lists, so orders, costs and the supplier prices agent have prices (Catalog → Import).",
    ar: "استورد قوائم أسعار مورديك لتتوفر الأسعار لأوامر الشراء والتكاليف ووكيل أسعار الموردين (الدليل ← الاستيراد).",
  },
  OPENING_STOCK: {
    en: "Count your stock and import the opening balances (Catalog → Import).",
    ar: "اجرد مخزونك واستورد الأرصدة الافتتاحية (الدليل ← الاستيراد).",
  },
  RECIPES: {
    en: "Import your recipes with their ingredient lines, so dishes have a food cost (Catalog → Import).",
    ar: "استورد وصفاتك بأسطر مكوناتها لتكون للأطباق تكلفة (الدليل ← الاستيراد).",
  },
  MENU: {
    en: "Import your menu items and prices — or read a printed menu from a photo — so the till can sell (Catalog → Import).",
    ar: "استورد أصناف قائمتك وأسعارها — أو اقرأ قائمة مطبوعة من صورة — لتتمكن نقطة البيع من البيع (الدليل ← الاستيراد).",
  },
  STOCK_LEVELS: {
    en: "Import minimum and maximum stock per warehouse, so reorder planning and the replenishment agent can work (Catalog → Import).",
    ar: "استورد الحد الأدنى والأقصى للمخزون لكل مستودع ليعمل تخطيط إعادة الطلب ووكيل التموين (الدليل ← الاستيراد).",
  },
  EMPLOYEES: {
    en: "Import your team with the employees template (Catalog → Import).",
    ar: "استورد فريقك بقالب الموظفين (الدليل ← الاستيراد).",
  },
  FOOD_SAFETY: {
    en: "Set up the temperature checkpoints (fridges, freezers, hot holding) on Food safety → Checkpoints.",
    ar: "أعدّ نقاط فحص الحرارة (الثلاجات والمجمدات والحفظ الساخن) في سلامة الغذاء ← نقاط الفحص.",
  },
  BUSINESS_CUSTOMERS: {
    en: "Import the business customers you invoice (Catalog → Import).",
    ar: "استورد عملاء الأعمال الذين تصدر لهم الفواتير (الدليل ← الاستيراد).",
  },
};

/** The follow-up for the next steps to do, at most three, in order. */
export function nextStepsFollowUp(
  missing: readonly GoLiveStepState[],
  done: number,
  total: number,
) {
  const next = missing.slice(0, 3);
  return {
    title: {
      en: `Set-up: ${done} of ${total} steps done — next, ${next.length} to do`,
      ar: `الإعداد: اكتملت ${done} من ${total} خطوات — التالي ${next.length}`,
    },
    body: {
      en: next.map((s, i) => `${i + 1}. ${STEP_TEXT[s.step].en}`).join(" "),
      ar: next.map((s, i) => `${i + 1}. ${STEP_TEXT[s.step].ar}`).join(" "),
    },
  };
}
