import { CATEGORY_TEMPLATE } from "@/modules/catalog/category-import";
import { MAX_PAYOUT_ROWS, PAYOUT_TEMPLATE } from "@/modules/delivery/payout-rules";
import { MAX_IMPORT_ROWS, OPENING_TEMPLATE, PRODUCT_TEMPLATE } from "@/modules/inventory/csv";
import { LINKS_TEMPLATE } from "@/modules/nutrition/reference-match";
import { MAX_SALES_ROWS, SALES_TEMPLATE } from "@/modules/sales/imports";
import type { TemplateDirections } from "@/lib/xlsx";

/**
 * Every upload template with its directions (DECISIONS.md ADR-272). The
 * template downloads as a workbook: a Data sheet with the columns and an
 * example, and a Directions sheet with what each column takes, in English
 * and Arabic. The CSV stays available with ?format=csv.
 */

/** Said on every template. */
const COMMON = (maxRows: number) => [
  {
    en: "Fill in the Data tab: keep the first row (the column names) exactly as it is, one record per row. Delete the example rows before uploading.",
    ar: "املأ تبويب Data: اترك الصف الأول (أسماء الأعمدة) كما هو تمامًا، وسجلًا واحدًا في كل صف. احذف صفوف المثال قبل الرفع.",
  },
  {
    en: `Upload this workbook as it is (.xlsx), or save the Data tab as "CSV UTF-8". This Directions tab is ignored on upload. At most ${maxRows} rows per file.`,
    ar: `ارفع هذا الملف كما هو (.xlsx)، أو احفظ تبويب Data بصيغة "CSV UTF-8". يُتجاهل تبويب الإرشادات هذا عند الرفع. ${maxRows} صف كحد أقصى في الملف.`,
  },
  {
    en: "Nothing is saved unless every row is valid; errors are listed by row and column so you can fix the file and upload it again.",
    ar: "لا يُحفظ شيء ما لم تكن كل الصفوف صحيحة؛ وتُعرض الأخطاء حسب الصف والعمود لتصحيح الملف ورفعه من جديد.",
  },
];

const DATE = {
  en: "a date as YYYY-MM-DD, e.g. 2027-01-31",
  ar: "تاريخ بصيغة YYYY-MM-DD، مثل 2027-01-31",
};
const AMOUNT = {
  en: "a number with a dot for decimals, no currency sign or thousands separator, e.g. 1250.50",
  ar: "رقم بنقطة للكسور العشرية، بلا رمز عملة أو فاصل آلاف، مثل 1250.50",
};

export const IMPORT_TEMPLATES = {
  products: {
    csv: PRODUCT_TEMPLATE,
    file: "products-template",
    directions: {
      title: { en: "Products import — directions", ar: "استيراد المنتجات — الإرشادات" },
      intro: [
        {
          en: "Adds new products to the catalog. An SKU that already exists is an error: products are never changed by an import.",
          ar: "يضيف منتجات جديدة إلى الدليل. رمز SKU الموجود مسبقًا خطأ: لا يغيّر الاستيراد أي منتج قائم.",
        },
        ...COMMON(MAX_IMPORT_ROWS),
      ],
      columns: [
        {
          column: "sku",
          required: true,
          en: "Your product code, unique: capital letters, digits, dot, dash and underscore (max 40), e.g. RICE-5KG.",
          ar: "رمز المنتج لديك، فريد: أحرف إنجليزية كبيرة وأرقام ونقطة وشرطة وشرطة سفلية (40 كحد أقصى)، مثل RICE-5KG.",
        },
        { column: "name_en", required: true, en: "Name in English.", ar: "الاسم بالإنجليزية." },
        { column: "name_ar", required: false, en: "Name in Arabic.", ar: "الاسم بالعربية." },
        {
          column: "type",
          required: true,
          en: "RAW_MATERIAL, SEMI_FINISHED, FINISHED_GOOD, PACKAGING or CONSUMABLE. Everyday words work too: Raw material, Ingredient, Prep, Finished, Packaging.",
          ar: "RAW_MATERIAL أو SEMI_FINISHED أو FINISHED_GOOD أو PACKAGING أو CONSUMABLE. وتُقبل كلمات مألوفة: مادة خام، نصف مصنع، منتج نهائي، تغليف، مستهلكات.",
        },
        {
          column: "base_unit",
          required: true,
          en: "The unit stock is kept in, as its code in Settings → Units, e.g. kg, l, each.",
          ar: "الوحدة التي يُحفظ بها المخزون، برمزها في الإعدادات ← الوحدات، مثل kg أو l أو each.",
        },
        {
          column: "lot_tracking",
          required: false,
          en: "NONE (default), LOT or LOT_AND_EXPIRY. Yes means LOT; Expiry or Lot & expiry means LOT_AND_EXPIRY.",
          ar: "NONE (افتراضي) أو LOT أو LOT_AND_EXPIRY. نعم تعني LOT؛ و Expiry أو Lot & expiry تعني LOT_AND_EXPIRY.",
        },
        {
          column: "shelf_life_days",
          required: false,
          en: "Whole days a new lot keeps, e.g. 5.",
          ar: "عدد الأيام الصحيحة لصلاحية الدفعة الجديدة، مثل 5.",
        },
        {
          column: "storage",
          required: false,
          en: "AMBIENT, CHILLED or FROZEN. Dry, Fridge and Freezer work too.",
          ar: "AMBIENT أو CHILLED أو FROZEN. وتُقبل أيضًا: جاف، مبرد، مجمد.",
        },
        {
          column: "reference_source",
          required: false,
          en: "To link nutrition data: USDA_FDC or OPEN_FOOD_FACTS (needs the nutrition right). Leave empty otherwise.",
          ar: "لربط بيانات القيمة الغذائية: USDA_FDC أو OPEN_FOOD_FACTS (يتطلب صلاحية التغذية). اتركه فارغًا خلاف ذلك.",
        },
        {
          column: "reference_id",
          required: false,
          en: "The food's id in that source, e.g. 171287. Required when reference_source is filled.",
          ar: "رقم الغذاء في ذلك المصدر، مثل 171287. مطلوب إذا مُلئ reference_source.",
        },
      ],
    },
  },
  opening: {
    csv: OPENING_TEMPLATE,
    file: "opening-balances-template",
    directions: {
      title: {
        en: "Opening balances import — directions",
        ar: "استيراد أرصدة أول المدة — الإرشادات",
      },
      intro: [
        {
          en: "Records the stock you hold when you start, per warehouse. Accepted only for a product with no other movements in that warehouse yet.",
          ar: "يسجّل المخزون الموجود لديك عند البدء، لكل مستودع. لا يُقبل إلا لمنتج ليس له حركات أخرى في ذلك المستودع بعد.",
        },
        ...COMMON(MAX_IMPORT_ROWS),
      ],
      columns: [
        {
          column: "warehouse_code",
          required: true,
          en: "The warehouse's code, as in Warehouses.",
          ar: "رمز المستودع كما في المستودعات.",
        },
        {
          column: "location_code",
          required: false,
          en: "A storage location's code in that warehouse; empty for the warehouse itself.",
          ar: "رمز موقع تخزين في ذلك المستودع؛ فارغ للمستودع نفسه.",
        },
        {
          column: "sku",
          required: true,
          en: "The product's SKU, as in the catalog.",
          ar: "رمز SKU للمنتج كما في الدليل.",
        },
        {
          column: "lot_code",
          required: false,
          en: "Required for lot-tracked products: the lot or batch number.",
          ar: "مطلوب للمنتجات المتتبعة بالدفعات: رقم الدفعة.",
        },
        {
          column: "expires_on",
          required: false,
          en: `Required for products tracked with expiry: ${DATE.en}.`,
          ar: `مطلوب للمنتجات المتتبعة بتاريخ انتهاء: ${DATE.ar}.`,
        },
        {
          column: "quantity",
          required: true,
          en: "The quantity on hand, more than 0, e.g. 25.",
          ar: "الكمية الموجودة، أكبر من 0، مثل 25.",
        },
        {
          column: "unit",
          required: true,
          en: "The unit of that quantity: the product's base unit or one it converts from, e.g. kg.",
          ar: "وحدة تلك الكمية: الوحدة الأساسية للمنتج أو وحدة تتحول إليها، مثل kg.",
        },
        {
          column: "unit_cost",
          required: false,
          en: `Cost per unit in the warehouse's currency: ${AMOUNT.en}. Without it the stock has no value until it is revalued.`,
          ar: `التكلفة لكل وحدة بعملة المستودع: ${AMOUNT.ar}. بدونها لا تكون للمخزون قيمة حتى يُعاد تقييمه.`,
        },
      ],
    },
  },
  categories: {
    csv: CATEGORY_TEMPLATE,
    file: "categories-template",
    directions: {
      title: {
        en: "Product categories import — directions",
        ar: "استيراد فئات المنتجات — الإرشادات",
      },
      intro: [
        {
          en: "Adds product categories, with sub-categories under a parent.",
          ar: "يضيف فئات المنتجات، مع فئات فرعية تحت فئة أم.",
        },
        ...COMMON(MAX_IMPORT_ROWS),
      ],
      columns: [
        {
          column: "code",
          required: true,
          en: "A unique code: capital letters, digits, dash and underscore, e.g. BEV-HOT.",
          ar: "رمز فريد: أحرف إنجليزية كبيرة وأرقام وشرطة وشرطة سفلية، مثل BEV-HOT.",
        },
        { column: "name", required: true, en: "Name in English.", ar: "الاسم بالإنجليزية." },
        { column: "name_ar", required: false, en: "Name in Arabic.", ar: "الاسم بالعربية." },
        {
          column: "parent_code",
          required: false,
          en: "The parent category's code, in this file or already in the system; empty for a top-level category.",
          ar: "رمز الفئة الأم، في هذا الملف أو الموجودة في النظام؛ فارغ لفئة رئيسية.",
        },
      ],
    },
  },
  links: {
    csv: LINKS_TEMPLATE,
    file: "nutrition-links-template",
    directions: {
      title: {
        en: "Nutrition links import — directions",
        ar: "استيراد روابط القيمة الغذائية — الإرشادات",
      },
      intro: [
        {
          en: "Links existing products to a food in a nutrition library, so their full nutrient profile is used.",
          ar: "يربط منتجات موجودة بغذاء في مكتبة غذائية، لتُستخدم قيمها الغذائية الكاملة.",
        },
        ...COMMON(MAX_IMPORT_ROWS),
      ],
      columns: [
        {
          column: "sku",
          required: true,
          en: "The product's SKU, as in the catalog.",
          ar: "رمز SKU للمنتج كما في الدليل.",
        },
        {
          column: "reference_source",
          required: true,
          en: "USDA_FDC, OPEN_FOOD_FACTS, WIKIDATA or MANUAL (a food in your own library). USDA and OFF work too.",
          ar: "USDA_FDC أو OPEN_FOOD_FACTS أو WIKIDATA أو MANUAL (غذاء في مكتبتك). وتُقبل USDA و OFF أيضًا.",
        },
        {
          column: "reference_id",
          required: true,
          en: "The food's id in that source: the FDC number, the barcode for Open Food Facts, the Q-number for Wikidata, or your library code.",
          ar: "رقم الغذاء في ذلك المصدر: رقم FDC، أو الباركود في Open Food Facts، أو رقم Q في Wikidata، أو رمز مكتبتك.",
        },
      ],
    },
  },
  sales: {
    csv: SALES_TEMPLATE,
    file: "sales-template",
    directions: {
      title: { en: "Sales import — directions", ar: "استيراد المبيعات — الإرشادات" },
      intro: [
        {
          en: "Sold items from another till or system, for one warehouse chosen on upload; their ingredients are taken from that warehouse's stock. A row whose external_id was imported before is skipped, so uploading a file twice posts nothing twice.",
          ar: "الأصناف المبيعة من نظام نقاط بيع آخر، لمستودع واحد يُختار عند الرفع؛ وتُخصم مكوناتها من مخزون ذلك المستودع. يُتخطى الصف الذي سبق استيراد external_id الخاص به، فرفع الملف مرتين لا يسجّل شيئًا مرتين.",
        },
        ...COMMON(MAX_SALES_ROWS),
      ],
      columns: [
        {
          column: "date",
          required: true,
          en: `The sales day: ${DATE.en}.`,
          ar: `يوم البيع: ${DATE.ar}.`,
        },
        {
          column: "external_id",
          required: true,
          en: "A unique id for the line in your till, e.g. receipt number and line, T-1001-1.",
          ar: "رقم فريد للسطر في نظامك، مثل رقم الإيصال والسطر T-1001-1.",
        },
        {
          column: "item_code",
          required: true,
          en: "A recipe's code (dish or preparation) or a product's SKU.",
          ar: "رمز وصفة (طبق أو تحضير) أو رمز SKU لمنتج.",
        },
        {
          column: "item_type",
          required: false,
          en: "RECIPE or PRODUCT; needed only when a recipe and a product share the code.",
          ar: "RECIPE أو PRODUCT؛ يلزم فقط إذا تشاركت وصفة ومنتج الرمز نفسه.",
        },
        {
          column: "quantity",
          required: true,
          en: "Portions for a dish, the yield unit for a preparation, the base unit for a product.",
          ar: "عدد الحصص للطبق، ووحدة الناتج للتحضير، والوحدة الأساسية للمنتج.",
        },
        {
          column: "net_amount",
          required: false,
          en: `Sales before VAT: ${AMOUNT.en}. Fill this or gross_amount, not both.`,
          ar: `المبيعات قبل ضريبة القيمة المضافة: ${AMOUNT.ar}. املأ هذا أو gross_amount، لا كليهما.`,
        },
        {
          column: "gross_amount",
          required: false,
          en: "Sales including VAT, same format; VAT is taken out with the tax code.",
          ar: "المبيعات شاملة الضريبة، بالصيغة نفسها؛ وتُطرح الضريبة حسب رمز الضريبة.",
        },
        {
          column: "tax_code",
          required: false,
          en: "A VAT code from Settings → Taxes; empty uses the recipe's own VAT code.",
          ar: "رمز ضريبة من الإعدادات ← الضرائب؛ إن تُرك فارغًا يُستخدم رمز ضريبة الوصفة.",
        },
        {
          column: "channel",
          required: false,
          en: "Free text for reports, e.g. dine-in, takeaway, delivery (max 40).",
          ar: "نص حر للتقارير، مثل dine-in أو takeaway أو delivery (40 حرفًا كحد أقصى).",
        },
      ],
    },
  },
  payouts: {
    csv: PAYOUT_TEMPLATE,
    file: "delivery-payout-template",
    directions: {
      title: {
        en: "Delivery platform payout import — directions",
        ar: "استيراد مدفوعات منصات التوصيل — الإرشادات",
      },
      intro: [
        {
          en: "One platform statement, renamed to these columns whatever the platform. Rows for the same order (an order and a later refund) are added together.",
          ar: "كشف واحد من المنصة، بأسماء هذه الأعمدة أيًا كانت المنصة. تُجمع صفوف الطلب نفسه (طلب ثم استرداد لاحق).",
        },
        ...COMMON(MAX_PAYOUT_ROWS),
      ],
      columns: [
        {
          column: "order_id",
          required: false,
          en: "The platform's order id; empty for an adjustment that is not an order.",
          ar: "رقم الطلب لدى المنصة؛ فارغ لتسوية ليست طلبًا.",
        },
        {
          column: "description",
          required: false,
          en: "What an adjustment is, e.g. Marketing campaign.",
          ar: "ما هي التسوية، مثل حملة تسويقية.",
        },
        {
          column: "gross",
          required: true,
          en: `What the customer paid on the platform: ${AMOUNT.en}.`,
          ar: `ما دفعه العميل على المنصة: ${AMOUNT.ar}.`,
        },
        {
          column: "commission",
          required: false,
          en: "The platform's commission.",
          ar: "عمولة المنصة.",
        },
        {
          column: "fees",
          required: false,
          en: "Other fees: payment, marketing, delivery.",
          ar: "رسوم أخرى: الدفع والتسويق والتوصيل.",
        },
        {
          column: "vat_on_fees",
          required: false,
          en: "VAT the platform charged on its commission and fees.",
          ar: "الضريبة التي فرضتها المنصة على عمولتها ورسومها.",
        },
        {
          column: "net",
          required: true,
          en: "Paid to you: gross − commission − fees − vat_on_fees (to within 0.01). Negative for a charge.",
          ar: "المدفوع لك: gross − commission − fees − vat_on_fees (بفارق لا يتجاوز 0.01). سالب للخصم.",
        },
      ],
    },
  },
} satisfies Record<string, { csv: string; file: string; directions: TemplateDirections }>;

export type ImportTemplateKind = keyof typeof IMPORT_TEMPLATES;
