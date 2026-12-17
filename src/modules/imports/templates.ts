import { CATEGORY_TEMPLATE } from "@/modules/catalog/category-import";
import { MAX_PAYOUT_ROWS, PAYOUT_TEMPLATE } from "@/modules/delivery/payout-rules";
import { MAX_IMPORT_ROWS, OPENING_TEMPLATE, PRODUCT_TEMPLATE } from "@/modules/inventory/csv";
import { LINKS_TEMPLATE } from "@/modules/nutrition/reference-match";
import { CUSTOMER_TEMPLATE, MAX_CUSTOMER_ROWS } from "@/modules/b2b/import";
import { EMPLOYEE_TEMPLATE, MAX_EMPLOYEE_ROWS } from "@/modules/hr/import";
import { MAX_MENU_ROWS, MENU_TEMPLATE } from "@/modules/menu/import";
import {
  LOG_MAX_AGE_DAYS,
  MAX_LOG_ROWS,
  TEMPERATURE_LOG_TEMPLATE,
} from "@/modules/foodsafety/log-import";
import { MAX_SETUP_ROWS, SETUP_TEMPLATES } from "./setup";
import { GUEST_TEMPLATE, MAX_GUEST_ROWS } from "@/modules/pos/customer-import";
import { MAX_PRICE_ROWS, PRICE_LIST_TEMPLATE } from "@/modules/procurement/price-list-import";
import { MAX_RECIPE_ROWS, RECIPE_TEMPLATE } from "@/modules/recipes/recipe-import";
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
  prices: {
    csv: PRICE_LIST_TEMPLATE,
    file: "supplier-price-list-template",
    directions: {
      title: {
        en: "Supplier price list — directions",
        ar: "قائمة أسعار الموردين — الإرشادات",
      },
      intro: [
        {
          en: "Sets what each supplier sells a product as and at what price: one row per supplier and product. A product the supplier already sells is updated; a new one is added. An empty optional cell keeps what is there.",
          ar: "يحدد ما يبيعه كل مورد من المنتجات وبأي سعر: صف لكل مورد ومنتج. يُحدَّث المنتج الذي يبيعه المورد مسبقًا، ويُضاف الجديد. الخلية الاختيارية الفارغة تُبقي القيمة الحالية.",
        },
        {
          en: "Prices are in the supplier's currency (set on the supplier), per purchase unit, before VAT. Orders and reorder planning use them as the default price.",
          ar: "الأسعار بعملة المورد (المحددة في بيانات المورد)، لكل وحدة شراء، قبل الضريبة. تستخدمها أوامر الشراء وتخطيط إعادة الطلب سعرًا افتراضيًا.",
        },
        ...COMMON(MAX_PRICE_ROWS),
      ],
      columns: [
        {
          column: "supplier_code",
          required: true,
          en: "The supplier's code, as on Suppliers, e.g. MILL.",
          ar: "رمز المورد كما في صفحة الموردين، مثل MILL.",
        },
        {
          column: "sku",
          required: true,
          en: "Your product's SKU, as in the catalog.",
          ar: "رمز SKU للمنتج كما في الدليل.",
        },
        {
          column: "purchase_unit",
          required: true,
          en: "The unit you buy it in, as its code in Settings → Units, e.g. kg, box. It must convert to the product's stock unit.",
          ar: "الوحدة التي تشتري بها، برمزها في الإعدادات ← الوحدات، مثل kg أو box. يجب أن تتحول إلى وحدة مخزون المنتج.",
        },
        {
          column: "price",
          required: true,
          en: `The price per purchase unit: ${AMOUNT.en}.`,
          ar: `السعر لكل وحدة شراء: ${AMOUNT.ar}.`,
        },
        {
          column: "supplier_sku",
          required: false,
          en: "The supplier's own item code. It also helps read their invoices from a photo.",
          ar: "رمز الصنف لدى المورد. ويساعد أيضًا في قراءة فواتيره من الصور.",
        },
        {
          column: "lead_time_days",
          required: false,
          en: "Whole days from order to delivery, e.g. 2.",
          ar: "عدد الأيام الصحيحة من الطلب إلى التسليم، مثل 2.",
        },
        {
          column: "min_order_quantity",
          required: false,
          en: "The smallest quantity the supplier takes, in the purchase unit.",
          ar: "أقل كمية يقبلها المورد، بوحدة الشراء.",
        },
        {
          column: "preferred",
          required: false,
          en: "yes to make this supplier the preferred source of the product (the others stop being preferred), no to stop. Only an approved supplier can be preferred.",
          ar: "yes لجعل هذا المورد المصدر المفضل للمنتج (ويتوقف الآخرون عن كونهم مفضلين)، و no لإلغاء ذلك. لا يكون مفضلًا إلا المورد المعتمد.",
        },
      ],
    },
  },
  recipes: {
    csv: RECIPE_TEMPLATE,
    file: "recipes-template",
    directions: {
      title: { en: "Recipes import — directions", ar: "استيراد الوصفات — الإرشادات" },
      intro: [
        {
          en: "Adds new recipes: one row per ingredient line. Fill the recipe's own columns (name, type, yield, portions, status) on its first row; on its other rows they can stay empty.",
          ar: "يضيف وصفات جديدة: صف لكل سطر مكوّن. املأ أعمدة الوصفة نفسها (الاسم والنوع والناتج والحصص والحالة) في صفها الأول؛ ويمكن تركها فارغة في بقية صفوفها.",
        },
        {
          en: "A recipe code that already exists is an error: an import never changes a recipe (make a new version on the recipe page instead). Preparations made in the same file can be used by the dishes in it.",
          ar: "رمز الوصفة الموجود مسبقًا خطأ: لا يغيّر الاستيراد أي وصفة (أنشئ إصدارًا جديدًا من صفحة الوصفة بدلًا من ذلك). ويمكن للأطباق استخدام التحضيرات المضافة في الملف نفسه.",
        },
        ...COMMON(MAX_RECIPE_ROWS),
      ],
      columns: [
        {
          column: "recipe_code",
          required: true,
          en: "The recipe's code, the same on all its rows: capital letters, digits, dash and underscore (max 20).",
          ar: "رمز الوصفة، نفسه في كل صفوفها: أحرف إنجليزية كبيرة وأرقام وشرطة وشرطة سفلية (20 كحد أقصى).",
        },
        {
          column: "recipe_name",
          required: true,
          en: "Name in English (first row of the recipe).",
          ar: "الاسم بالإنجليزية (الصف الأول للوصفة).",
        },
        {
          column: "recipe_name_ar",
          required: false,
          en: "Name in Arabic.",
          ar: "الاسم بالعربية.",
        },
        {
          column: "type",
          required: true,
          en: "DISH (sold on the menu) or PREPARATION (a sauce, dough or base used in other recipes). Dish and Prep work too.",
          ar: "DISH (يُباع في القائمة) أو PREPARATION (صلصة أو عجينة أو قاعدة تُستخدم في وصفات أخرى). وتُقبل أيضًا: طبق، تحضير.",
        },
        {
          column: "yield_quantity",
          required: true,
          en: "What one batch makes, in yield_unit, e.g. 5.",
          ar: "ما تنتجه الدفعة الواحدة بوحدة yield_unit، مثل 5.",
        },
        {
          column: "yield_unit",
          required: true,
          en: "A unit of fixed size, as its code in Settings → Units, e.g. kg, l, each.",
          ar: "وحدة ذات حجم ثابت، برمزها في الإعدادات ← الوحدات، مثل kg أو l أو each.",
        },
        {
          column: "portions",
          required: false,
          en: "Portions one batch serves. Required for a DISH.",
          ar: "عدد الحصص التي تخدمها الدفعة. مطلوب للطبق DISH.",
        },
        {
          column: "status",
          required: false,
          en: "ACTIVE (default: used for costing and sales right away) or DRAFT (to review and activate on the recipe page).",
          ar: "ACTIVE (افتراضي: يُستخدم للتكلفة والمبيعات فورًا) أو DRAFT (للمراجعة والتفعيل من صفحة الوصفة).",
        },
        {
          column: "ingredient",
          required: true,
          en: "A product's SKU, or the code of a PREPARATION recipe (existing or in this file).",
          ar: "رمز SKU لمنتج، أو رمز وصفة من نوع PREPARATION (موجودة أو في هذا الملف).",
        },
        {
          column: "ingredient_type",
          required: false,
          en: "PRODUCT or RECIPE: only needed when a SKU and a recipe code are the same.",
          ar: "PRODUCT أو RECIPE: يلزم فقط إذا تطابق رمز SKU مع رمز وصفة.",
        },
        {
          column: "quantity",
          required: true,
          en: "The net quantity used, in unit, e.g. 0.25.",
          ar: "الكمية الصافية المستخدمة بوحدة unit، مثل 0.25.",
        },
        {
          column: "unit",
          required: true,
          en: "The unit of the quantity; it must convert to the product's stock unit or the preparation's yield unit.",
          ar: "وحدة الكمية؛ يجب أن تتحول إلى وحدة مخزون المنتج أو وحدة ناتج التحضير.",
        },
        {
          column: "waste_percent",
          required: false,
          en: "Trim and prep loss in percent (0 to under 100), e.g. 10.",
          ar: "نسبة الهدر في التنظيف والتحضير (من 0 إلى أقل من 100)، مثل 10.",
        },
        {
          column: "note",
          required: false,
          en: "A short note on the line, e.g. peeled.",
          ar: "ملاحظة قصيرة على السطر، مثل مقشّر.",
        },
      ],
    },
  },
  menu: {
    csv: MENU_TEMPLATE,
    file: "menu-items-template",
    directions: {
      title: { en: "Menu items and prices — directions", ar: "أصناف القائمة وأسعارها — الإرشادات" },
      intro: [
        {
          en: "One row per menu item. To give an item other prices in some branches, add a row with the same item_code, the branch_code and its prices; the item's own columns stay empty on that row.",
          ar: "صف لكل صنف في القائمة. لتحديد أسعار مختلفة للصنف في بعض الفروع، أضف صفًا بنفس item_code مع branch_code وأسعاره؛ وتبقى أعمدة الصنف نفسه فارغة في ذلك الصف.",
        },
        {
          en: "A new item_code adds the item; a category that does not exist yet is added. An item_code already on the menu only adds prices: leave its other columns empty (change the item itself on its page).",
          ar: "رمز item_code الجديد يضيف الصنف؛ وتُضاف الفئة غير الموجودة. ورمز موجود في القائمة يضيف أسعارًا فقط: اترك أعمدته الأخرى فارغة (عدّل الصنف من صفحته).",
        },
        {
          en: "Prices are dated and kept: a new price starts on effective_from and the old one stays in the history. Enter them including VAT when your tax settings say prices include tax.",
          ar: "الأسعار مؤرخة ومحفوظة: يبدأ السعر الجديد من effective_from ويبقى القديم في السجل. أدخلها شاملة الضريبة إذا كانت إعدادات الضريبة تنص على ذلك.",
        },
        ...COMMON(MAX_MENU_ROWS),
      ],
      columns: [
        {
          column: "item_code",
          required: true,
          en: "The item's code: capital letters, digits, dash and underscore (max 20).",
          ar: "رمز الصنف: أحرف إنجليزية كبيرة وأرقام وشرطة وشرطة سفلية (20 كحد أقصى).",
        },
        {
          column: "name",
          required: true,
          en: "Name in English (new items).",
          ar: "الاسم بالإنجليزية (للأصناف الجديدة).",
        },
        { column: "name_ar", required: false, en: "Name in Arabic.", ar: "الاسم بالعربية." },
        {
          column: "category",
          required: true,
          en: "The menu category's name, e.g. Mains. A new name adds the category.",
          ar: "اسم فئة القائمة، مثل الأطباق الرئيسية. الاسم الجديد يضيف الفئة.",
        },
        {
          column: "recipe_code",
          required: false,
          en: "For a dish: its recipe code (a DISH recipe). Fill this or sku, not both.",
          ar: "للطبق: رمز وصفته (وصفة من نوع DISH). املأ هذا أو sku، لا كليهما.",
        },
        {
          column: "sku",
          required: false,
          en: "For a product sold as it is (a drink, a packaged item): its SKU.",
          ar: "لمنتج يُباع كما هو (مشروب أو صنف معبأ): رمز SKU الخاص به.",
        },
        {
          column: "product_quantity",
          required: false,
          en: "For a product: how much of its stock unit one sale uses; empty means 1.",
          ar: "للمنتج: الكمية المستخدمة من وحدة مخزونه في كل بيع؛ الفارغ يعني 1.",
        },
        {
          column: "barcode",
          required: false,
          en: "A barcode to scan at the till, e.g. 6281234567895.",
          ar: "باركود للمسح عند نقطة البيع، مثل 6281234567895.",
        },
        {
          column: "tax_code",
          required: false,
          en: "A sales VAT code from Settings → Tax; empty uses the recipe's or the default.",
          ar: "رمز ضريبة مبيعات من الإعدادات ← الضريبة؛ الفارغ يستخدم رمز الوصفة أو الافتراضي.",
        },
        {
          column: "branch_code",
          required: false,
          en: "Empty: the prices apply to all branches. A branch code: these prices for that branch only.",
          ar: "فارغ: تنطبق الأسعار على كل الفروع. رمز فرع: هذه الأسعار لذلك الفرع فقط.",
        },
        {
          column: "price_dine_in",
          required: false,
          en: `The dine-in price: ${AMOUNT.en}. Leave a channel empty to keep its current price.`,
          ar: `سعر الصالة: ${AMOUNT.ar}. اترك القناة فارغة للإبقاء على سعرها الحالي.`,
        },
        {
          column: "price_takeaway",
          required: false,
          en: "The takeaway price.",
          ar: "سعر السفري.",
        },
        {
          column: "price_delivery",
          required: false,
          en: "The delivery price.",
          ar: "سعر التوصيل.",
        },
        {
          column: "effective_from",
          required: false,
          en: `When the prices start: ${DATE.en}. Empty means today.`,
          ar: `تاريخ بدء الأسعار: ${DATE.ar}. الفارغ يعني اليوم.`,
        },
      ],
    },
  },
  employees: {
    csv: EMPLOYEE_TEMPLATE,
    file: "employees-template",
    directions: {
      title: { en: "Employees import — directions", ar: "استيراد الموظفين — الإرشادات" },
      intro: [
        {
          en: "Adds new employees, one per row. An employee number already used is an error: an import never changes a person's record (edit it on the employee's page).",
          ar: "يضيف موظفين جددًا، موظفًا في كل صف. رقم الموظف المستخدم مسبقًا خطأ: لا يغيّر الاستيراد سجل أي شخص (عدّله من صفحة الموظف).",
        },
        {
          en: "A manager can be an existing employee or another row in this file (give that row a number). You need the HR right at each row's branch. Salaries, bank accounts and app accounts are set on each employee's page.",
          ar: "يمكن أن يكون المدير موظفًا حاليًا أو صفًا آخر في هذا الملف (أعطِ ذلك الصف رقمًا). تحتاج صلاحية الموارد البشرية في فرع كل صف. تُضبط الرواتب والحسابات البنكية وحسابات التطبيق من صفحة كل موظف.",
        },
        ...COMMON(MAX_EMPLOYEE_ROWS),
      ],
      columns: [
        {
          column: "number",
          required: false,
          en: "Employee number: letters, digits, dot, dash, underscore (max 30). Empty: the next number is given.",
          ar: "رقم الموظف: أحرف وأرقام ونقطة وشرطة وشرطة سفلية (30 كحد أقصى). الفارغ: يُعطى الرقم التالي.",
        },
        { column: "first_name", required: true, en: "First name.", ar: "الاسم الأول." },
        { column: "last_name", required: true, en: "Last name.", ar: "اسم العائلة." },
        {
          column: "name_ar",
          required: false,
          en: "Full name in Arabic.",
          ar: "الاسم الكامل بالعربية.",
        },
        {
          column: "job_title",
          required: true,
          en: "Job title, e.g. Chef.",
          ar: "المسمى الوظيفي، مثل طاهٍ.",
        },
        {
          column: "branch_code",
          required: true,
          en: "The branch's code, as on Branches.",
          ar: "رمز الفرع كما في صفحة الفروع.",
        },
        {
          column: "department_code",
          required: false,
          en: "The department's code, as on HR → Departments.",
          ar: "رمز القسم كما في الموارد البشرية ← الأقسام.",
        },
        {
          column: "manager_number",
          required: false,
          en: "The manager's employee number: an existing employee or a row in this file.",
          ar: "رقم موظف المدير: موظف حالي أو صف في هذا الملف.",
        },
        {
          column: "employment_type",
          required: true,
          en: "FULL_TIME, PART_TIME, CONTRACT or TEMPORARY. Full time, Part time, Contract and Temporary work too.",
          ar: "FULL_TIME أو PART_TIME أو CONTRACT أو TEMPORARY. وتُقبل أيضًا: دوام كامل، دوام جزئي، عقد، مؤقت.",
        },
        {
          column: "hire_date",
          required: true,
          en: `Hire date: ${DATE.en}.`,
          ar: `تاريخ التعيين: ${DATE.ar}.`,
        },
        {
          column: "email",
          required: false,
          en: "Work or personal email.",
          ar: "البريد الإلكتروني.",
        },
        {
          column: "phone",
          required: false,
          en: "Phone, digits with + ( ) - and spaces, e.g. +966500000001.",
          ar: "الهاتف: أرقام مع + ( ) - والمسافات، مثل +966500000001.",
        },
        {
          column: "nationality",
          required: false,
          en: "Two-letter country code, e.g. SA, EG, IN.",
          ar: "رمز الدولة من حرفين، مثل SA أو EG أو IN.",
        },
        {
          column: "national_id",
          required: false,
          en: "National ID or iqama number; shown only to people who manage HR.",
          ar: "رقم الهوية أو الإقامة؛ يظهر فقط لمن يدير الموارد البشرية.",
        },
      ],
    },
  },
  customers: {
    csv: CUSTOMER_TEMPLATE,
    file: "business-customers-template",
    directions: {
      title: { en: "Business customers — directions", ar: "عملاء الأعمال — الإرشادات" },
      intro: [
        {
          en: "Adds new business customers (the accounts you invoice), one per row. A code already used is an error: an import never changes a customer.",
          ar: "يضيف عملاء أعمال جددًا (الحسابات التي تصدر لها الفواتير)، عميلًا في كل صف. الرمز المستخدم مسبقًا خطأ: لا يغيّر الاستيراد أي عميل.",
        },
        {
          en: "For standard e-invoices in Saudi Arabia, fill the VAT number and the address columns.",
          ar: "للفواتير الإلكترونية القياسية في السعودية، املأ الرقم الضريبي وأعمدة العنوان.",
        },
        ...COMMON(MAX_CUSTOMER_ROWS),
      ],
      columns: [
        {
          column: "code",
          required: true,
          en: "The customer's code: capital letters, digits, dash and underscore (max 20).",
          ar: "رمز العميل: أحرف إنجليزية كبيرة وأرقام وشرطة وشرطة سفلية (20 كحد أقصى).",
        },
        {
          column: "name",
          required: true,
          en: "Legal or trading name.",
          ar: "الاسم القانوني أو التجاري.",
        },
        { column: "name_ar", required: false, en: "Name in Arabic.", ar: "الاسم بالعربية." },
        {
          column: "vat_number",
          required: false,
          en: "VAT registration number.",
          ar: "رقم التسجيل الضريبي.",
        },
        {
          column: "cr_number",
          required: false,
          en: "Commercial registration number.",
          ar: "رقم السجل التجاري.",
        },
        { column: "email", required: false, en: "Accounts email.", ar: "بريد الحسابات." },
        { column: "phone", required: false, en: "Phone.", ar: "الهاتف." },
        { column: "street", required: false, en: "Street.", ar: "الشارع." },
        {
          column: "building_number",
          required: false,
          en: "Building number: 4 digits.",
          ar: "رقم المبنى: 4 أرقام.",
        },
        { column: "district", required: false, en: "District.", ar: "الحي." },
        { column: "city", required: false, en: "City.", ar: "المدينة." },
        {
          column: "postal_code",
          required: false,
          en: "Postal code: 5 digits in Saudi Arabia.",
          ar: "الرمز البريدي: 5 أرقام في السعودية.",
        },
        {
          column: "country_code",
          required: false,
          en: "Two-letter country code; empty means SA.",
          ar: "رمز الدولة من حرفين؛ الفارغ يعني SA.",
        },
        {
          column: "payment_terms_days",
          required: false,
          en: "Days to pay an invoice, 0 to 365, e.g. 30.",
          ar: "أيام سداد الفاتورة من 0 إلى 365، مثل 30.",
        },
        {
          column: "currency",
          required: false,
          en: "Currency of their orders and invoices, e.g. USD; empty means your base currency.",
          ar: "عملة طلباته وفواتيره، مثل USD؛ الفارغ يعني عملتك الأساسية.",
        },
      ],
    },
  },
  guests: {
    csv: GUEST_TEMPLATE,
    file: "guests-template",
    directions: {
      title: { en: "Guests import — directions", ar: "استيراد الضيوف — الإرشادات" },
      intro: [
        {
          en: "Adds guests to your customer list and loyalty programme, one per row. A phone number already on file is an error: an import never changes a guest.",
          ar: "يضيف ضيوفًا إلى قائمة العملاء وبرنامج الولاء، ضيفًا في كل صف. رقم الهاتف الموجود مسبقًا خطأ: لا يغيّر الاستيراد أي ضيف.",
        },
        {
          en: "Put yes in marketing_consent only for guests who agreed to receive offers (PDPL); the consent is recorded with the time of the import.",
          ar: "اكتب yes في marketing_consent فقط للضيوف الذين وافقوا على تلقي العروض (نظام حماية البيانات الشخصية)؛ وتُسجَّل الموافقة بوقت الاستيراد.",
        },
        ...COMMON(MAX_GUEST_ROWS),
      ],
      columns: [
        { column: "name", required: true, en: "The guest's name.", ar: "اسم الضيف." },
        {
          column: "phone",
          required: true,
          en: "Mobile number in international form (+9665…) or a Saudi mobile (05…).",
          ar: "رقم الجوال بالصيغة الدولية (+9665…) أو جوال سعودي (05…).",
        },
        { column: "email", required: false, en: "Email.", ar: "البريد الإلكتروني." },
        {
          column: "marketing_consent",
          required: false,
          en: "yes when the guest agreed to receive offers; no or empty otherwise.",
          ar: "yes إذا وافق الضيف على تلقي العروض؛ و no أو فارغ خلاف ذلك.",
        },
      ],
    },
  },
  suppliers: {
    csv: SETUP_TEMPLATES.suppliers,
    file: "suppliers-template",
    directions: {
      title: { en: "Suppliers import — directions", ar: "استيراد الموردين — الإرشادات" },
      intro: [
        {
          en: "Adds new suppliers, one per row. A code already used is an error: an import never changes a record (edit it on its page). When your settings ask for supplier approval, they wait for a second person to approve them.",
          ar: "يضيف موردين جددًا، موردًا في كل صف. الرمز المستخدم مسبقًا خطأ: لا يغيّر الاستيراد أي سجل (عدّله من صفحته). إذا كانت الإعدادات تتطلب اعتماد الموردين، ينتظرون اعتماد شخص آخر.",
        },
        ...COMMON(MAX_SETUP_ROWS),
      ],
      columns: [
        {
          column: "code",
          required: true,
          en: "The supplier's code: capital letters, digits, dash and underscore (max 20).",
          ar: "رمز المورد: أحرف إنجليزية كبيرة وأرقام وشرطة وشرطة سفلية (20 كحد أقصى).",
        },
        { column: "name", required: true, en: "Name.", ar: "الاسم." },
        { column: "name_ar", required: false, en: "Name in Arabic.", ar: "الاسم بالعربية." },
        {
          column: "vat_number",
          required: false,
          en: "VAT registration number.",
          ar: "رقم التسجيل الضريبي.",
        },
        { column: "contact_name", required: false, en: "Contact person.", ar: "اسم جهة الاتصال." },
        { column: "email", required: false, en: "Email for orders.", ar: "بريد الطلبات." },
        { column: "phone", required: false, en: "Phone.", ar: "الهاتف." },
        { column: "address", required: false, en: "Address.", ar: "العنوان." },
        {
          column: "payment_terms_days",
          required: false,
          en: "Days to pay an invoice, e.g. 30.",
          ar: "أيام سداد الفاتورة، مثل 30.",
        },
        {
          column: "lead_time_days",
          required: false,
          en: "Days from order to delivery, e.g. 2.",
          ar: "الأيام من الطلب إلى التسليم، مثل 2.",
        },
        {
          column: "currency",
          required: false,
          en: "Currency of their documents, e.g. USD; empty means your base currency.",
          ar: "عملة مستنداته، مثل USD؛ الفارغ يعني عملتك الأساسية.",
        },
      ],
    },
  },
  warehouses: {
    csv: SETUP_TEMPLATES.warehouses,
    file: "warehouses-template",
    directions: {
      title: { en: "Warehouses import — directions", ar: "استيراد المستودعات — الإرشادات" },
      intro: [
        {
          en: "Adds new warehouses (stores) to your branches, one per row. A code already used is an error: an import never changes a record (edit it on its page).",
          ar: "يضيف مستودعات (مخازن) جديدة إلى فروعك، مستودعًا في كل صف. الرمز المستخدم مسبقًا خطأ: لا يغيّر الاستيراد أي سجل (عدّله من صفحته).",
        },
        ...COMMON(MAX_SETUP_ROWS),
      ],
      columns: [
        {
          column: "branch_code",
          required: true,
          en: "The branch's code, as on Branches.",
          ar: "رمز الفرع كما في صفحة الفروع.",
        },
        {
          column: "code",
          required: true,
          en: "The warehouse's code, unique in the organization, e.g. MAIN.",
          ar: "رمز المستودع، فريد في المنظمة، مثل MAIN.",
        },
        {
          column: "name",
          required: true,
          en: "Name, e.g. Main store.",
          ar: "الاسم، مثل المخزن الرئيسي.",
        },
        {
          column: "type",
          required: true,
          en: "MAIN, KITCHEN_STORE, BAR, TRANSIT or OTHER.",
          ar: "MAIN أو KITCHEN_STORE أو BAR أو TRANSIT أو OTHER.",
        },
      ],
    },
  },
  locations: {
    csv: SETUP_TEMPLATES.locations,
    file: "storage-locations-template",
    directions: {
      title: { en: "Storage locations — directions", ar: "مواقع التخزين — الإرشادات" },
      intro: [
        {
          en: "Adds new storage locations (shelves, chillers, freezers) inside your warehouses, one per row. A code already used is an error: an import never changes a record (edit it on its page).",
          ar: "يضيف مواقع تخزين جديدة (رفوف وثلاجات ومجمدات) داخل مستودعاتك، موقعًا في كل صف. الرمز المستخدم مسبقًا خطأ: لا يغيّر الاستيراد أي سجل (عدّله من صفحته).",
        },
        ...COMMON(MAX_SETUP_ROWS),
      ],
      columns: [
        {
          column: "warehouse_code",
          required: true,
          en: "The warehouse's code.",
          ar: "رمز المستودع.",
        },
        {
          column: "code",
          required: true,
          en: "The location's code, unique in its warehouse, e.g. DRY-A.",
          ar: "رمز الموقع، فريد في مستودعه، مثل DRY-A.",
        },
        {
          column: "name",
          required: true,
          en: "Name, e.g. Dry store shelf A.",
          ar: "الاسم، مثل رف المخزن الجاف A.",
        },
        {
          column: "temperature_zone",
          required: true,
          en: "AMBIENT, CHILLED or FROZEN. Dry, Fridge and Freezer work too.",
          ar: "AMBIENT أو CHILLED أو FROZEN. وتُقبل أيضًا: جاف، مبرد، مجمد.",
        },
        {
          column: "zone",
          required: false,
          en: "What it is used for: RECEIVING, QUARANTINE, STORAGE (default), PICKING or DISPATCH.",
          ar: "الاستخدام: RECEIVING أو QUARANTINE أو STORAGE (افتراضي) أو PICKING أو DISPATCH.",
        },
      ],
    },
  },
  equipment: {
    csv: SETUP_TEMPLATES.equipment,
    file: "equipment-template",
    directions: {
      title: { en: "Equipment import — directions", ar: "استيراد المعدات — الإرشادات" },
      intro: [
        {
          en: "Adds new equipment to the food-safety register, one per row: fridges, freezers, ovens, thermometers, scales. A code already used at the branch is an error.",
          ar: "يضيف معدات جديدة إلى سجل سلامة الغذاء، جهازًا في كل صف: ثلاجات ومجمدات وأفران وموازين حرارة وموازين. الرمز المستخدم مسبقًا في الفرع خطأ.",
        },
        ...COMMON(MAX_SETUP_ROWS),
      ],
      columns: [
        { column: "branch_code", required: true, en: "The branch's code.", ar: "رمز الفرع." },
        {
          column: "code",
          required: true,
          en: "The equipment's code, unique at the branch, e.g. FR-01.",
          ar: "رمز الجهاز، فريد في الفرع، مثل FR-01.",
        },
        {
          column: "name",
          required: true,
          en: "Name, e.g. Walk-in chiller.",
          ar: "الاسم، مثل غرفة التبريد.",
        },
        {
          column: "type",
          required: true,
          en: "THERMOMETER, FRIDGE, FREEZER, OVEN, HOT_HOLDING, SCALE, DISHWASHER, EXTRACTION or OTHER.",
          ar: "THERMOMETER أو FRIDGE أو FREEZER أو OVEN أو HOT_HOLDING أو SCALE أو DISHWASHER أو EXTRACTION أو OTHER.",
        },
        { column: "serial_number", required: false, en: "Serial number.", ar: "الرقم التسلسلي." },
        {
          column: "location",
          required: false,
          en: "Where it stands, e.g. Back kitchen.",
          ar: "مكانه، مثل المطبخ الخلفي.",
        },
        {
          column: "calibration_interval_days",
          required: false,
          en: "Days between calibrations (1 to 3650); empty means not calibrated.",
          ar: "الأيام بين المعايرات (1 إلى 3650)؛ الفارغ يعني بلا معايرة.",
        },
        {
          column: "maintenance_interval_days",
          required: false,
          en: "Days between planned maintenance (1 to 3650).",
          ar: "الأيام بين الصيانات المخططة (1 إلى 3650).",
        },
      ],
    },
  },
  levels: {
    csv: SETUP_TEMPLATES.levels,
    file: "stock-levels-template",
    directions: {
      title: {
        en: "Minimum and maximum stock — directions",
        ar: "الحد الأدنى والأقصى للمخزون — الإرشادات",
      },
      intro: [
        {
          en: "Sets each product's minimum and maximum stock in a warehouse, one per row. Reorder planning suggests an order when stock falls below the minimum, up to the maximum. A level already set is replaced.",
          ar: "يحدد الحد الأدنى والأقصى لمخزون كل منتج في مستودع، صفًا لكل منتج. يقترح تخطيط إعادة الطلب أمر شراء عندما ينخفض المخزون عن الحد الأدنى، حتى الحد الأقصى. يحل المستوى الجديد محل المحدد سابقًا.",
        },
        ...COMMON(MAX_SETUP_ROWS),
      ],
      columns: [
        {
          column: "warehouse_code",
          required: true,
          en: "The warehouse's code.",
          ar: "رمز المستودع.",
        },
        { column: "sku", required: true, en: "The product's SKU.", ar: "رمز SKU للمنتج." },
        {
          column: "unit",
          required: false,
          en: "The unit of the quantities; empty means the product's stock unit.",
          ar: "وحدة الكميات؛ الفارغ يعني وحدة مخزون المنتج.",
        },
        {
          column: "min_quantity",
          required: true,
          en: "Order when stock falls below this, e.g. 50 (0 is allowed).",
          ar: "اطلب عندما ينخفض المخزون عن هذا، مثل 50 (يُسمح بـ 0).",
        },
        {
          column: "max_quantity",
          required: true,
          en: "Order up to this, at least the minimum, e.g. 200.",
          ar: "اطلب حتى هذا، على الأقل الحد الأدنى، مثل 200.",
        },
      ],
    },
  },
  templog: {
    csv: TEMPERATURE_LOG_TEMPLATE,
    file: "temperature-log-template",
    directions: {
      title: { en: "Temperature log — directions", ar: "سجل درجات الحرارة — الإرشادات" },
      intro: [
        {
          en: `Adds temperature readings taken earlier — from a paper log or a digital logger — one per row, at the time each was taken (at most ${LOG_MAX_AGE_DAYS} days back). The checkpoint's limits apply as when recorded by hand.`,
          ar: `يضيف قراءات حرارة أُخذت سابقًا — من سجل ورقي أو جهاز تسجيل — قراءة في كل صف، بوقت أخذها (حتى ${LOG_MAX_AGE_DAYS} يومًا للخلف). تنطبق حدود نقطة الفحص كما عند التسجيل اليدوي.`,
        },
        {
          en: "A reading out of range needs the action taken in corrective_note, and opens a non-conformance. Only enter what was really measured: the person who uploads the file records it.",
          ar: "القراءة خارج الحدود تحتاج الإجراء المتخذ في corrective_note، وتفتح حالة عدم مطابقة. أدخل فقط ما قيس فعلًا: من يرفع الملف هو من يسجّله.",
        },
        ...COMMON(MAX_LOG_ROWS),
      ],
      columns: [
        { column: "branch_code", required: true, en: "The branch's code.", ar: "رمز الفرع." },
        {
          column: "checkpoint_code",
          required: true,
          en: "The checkpoint's code, as on Food safety → Checkpoints, e.g. FR-01.",
          ar: "رمز نقطة الفحص كما في سلامة الغذاء ← نقاط الفحص، مثل FR-01.",
        },
        {
          column: "date",
          required: true,
          en: `The day it was taken: ${DATE.en}.`,
          ar: `يوم أخذ القراءة: ${DATE.ar}.`,
        },
        {
          column: "time",
          required: true,
          en: "The time it was taken, HH:MM in 24 hours, branch time, e.g. 08:00.",
          ar: "وقت أخذ القراءة، HH:MM بنظام 24 ساعة بتوقيت الفرع، مثل 08:00.",
        },
        {
          column: "value_celsius",
          required: true,
          en: "The temperature in °C, one decimal, e.g. 3.5 or -18.",
          ar: "درجة الحرارة بالمئوية، بخانة عشرية واحدة، مثل 3.5 أو -18.",
        },
        {
          column: "corrective_note",
          required: false,
          en: "What was done when the reading was out of range. Required then.",
          ar: "ما تم عمله عندما كانت القراءة خارج الحدود. مطلوب حينها.",
        },
        {
          column: "note",
          required: false,
          en: "Initials or a remark.",
          ar: "الأحرف الأولى أو ملاحظة.",
        },
      ],
    },
  },
} satisfies Record<string, { csv: string; file: string; directions: TemplateDirections }>;

export type ImportTemplateKind = keyof typeof IMPORT_TEMPLATES;
