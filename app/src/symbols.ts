export interface SymbolItem {
  id: string;
  label: string;
  latex: string;
  typst: string;
  template?: boolean;
}

export interface SymbolCategory {
  id: string;
  titleKey: string;
  items: SymbolItem[];
}

function item(id: string, label: string, latex: string, typst?: string): SymbolItem {
  return { id, label, latex, typst: typst ?? label };
}

function template(id: string, label: string, latex: string, typst: string): SymbolItem {
  return { id, label, latex, typst, template: true };
}

const GREEK = [
  item("greek.alpha", "\u03b1", "\\alpha "),
  item("greek.beta", "\u03b2", "\\beta "),
  item("greek.gamma", "\u03b3", "\\gamma "),
  item("greek.delta", "\u03b4", "\\delta "),
  item("greek.epsilon", "\u03b5", "\\varepsilon "),
  item("greek.epsilon2", "\u03f5", "\\epsilon "),
  item("greek.zeta", "\u03b6", "\\zeta "),
  item("greek.eta", "\u03b7", "\\eta "),
  item("greek.theta", "\u03b8", "\\theta "),
  item("greek.theta2", "\u03d1", "\\vartheta "),
  item("greek.iota", "\u03b9", "\\iota "),
  item("greek.kappa", "\u03ba", "\\kappa "),
  item("greek.lambda", "\u03bb", "\\lambda "),
  item("greek.mu", "\u03bc", "\\mu "),
  item("greek.nu", "\u03bd", "\\nu "),
  item("greek.xi", "\u03be", "\\xi "),
  item("greek.pi", "\u03c0", "\\pi "),
  item("greek.pi2", "\u03d6", "\\varpi "),
  item("greek.rho", "\u03c1", "\\rho "),
  item("greek.rho2", "\u03f1", "\\varrho "),
  item("greek.sigma", "\u03c3", "\\sigma "),
  item("greek.sigma2", "\u03c2", "\\varsigma "),
  item("greek.tau", "\u03c4", "\\tau "),
  item("greek.upsilon", "\u03c5", "\\upsilon "),
  item("greek.phi", "\u03c6", "\\varphi "),
  item("greek.phi2", "\u03d5", "\\phi "),
  item("greek.chi", "\u03c7", "\\chi "),
  item("greek.psi", "\u03c8", "\\psi "),
  item("greek.omega", "\u03c9", "\\omega "),
  item("greek.Gamma", "\u0393", "\\Gamma "),
  item("greek.Delta", "\u0394", "\\Delta "),
  item("greek.Theta", "\u0398", "\\Theta "),
  item("greek.Lambda", "\u039b", "\\Lambda "),
  item("greek.Xi", "\u039e", "\\Xi "),
  item("greek.Pi", "\u03a0", "\\Pi "),
  item("greek.Sigma", "\u03a3", "\\Sigma "),
  item("greek.Upsilon", "\u03a5", "\\Upsilon "),
  item("greek.Phi", "\u03a6", "\\Phi "),
  item("greek.Psi", "\u03a8", "\\Psi "),
  item("greek.Omega", "\u03a9", "\\Omega "),
  item("greek.Alpha", "\u0391", "A"),
  item("greek.Beta", "\u0392", "B"),
  item("greek.Epsilon", "\u0395", "E"),
  item("greek.Zeta", "\u0396", "Z"),
  item("greek.Eta", "\u0397", "H"),
  item("greek.Iota", "\u0399", "I"),
  item("greek.Kappa", "\u039a", "K"),
  item("greek.Mu", "\u039c", "M"),
  item("greek.Nu", "\u039d", "N"),
  item("greek.Omicron", "\u039f", "O"),
  item("greek.Rho", "\u03a1", "P"),
  item("greek.Tau", "\u03a4", "T"),
  item("greek.Chi", "\u03a7", "X"),
];

const ARROWS = [
  item("arrow.to", "\u2192", "\\to "),
  item("arrow.left", "\u2190", "\\leftarrow "),
  item("arrow.up", "\u2191", "\\uparrow "),
  item("arrow.down", "\u2193", "\\downarrow "),
  item("arrow.leftright", "\u2194", "\\leftrightarrow "),
  item("arrow.Rightarrow", "\u21d2", "\\Rightarrow "),
  item("arrow.Leftarrow", "\u21d0", "\\Leftarrow "),
  item("arrow.Leftrightarrow", "\u21d4", "\\Leftrightarrow "),
  item("arrow.mapsto", "\u21a6", "\\mapsto "),
  item("arrow.longto", "\u27f6", "\\longrightarrow "),
  item("arrow.Longrightarrow", "\u27f9", "\\Longrightarrow "),
  item("arrow.longleft", "\u27f5", "\\longleftarrow "),
  item("arrow.Longleftarrow", "\u27f8", "\\Longleftarrow "),
  item("arrow.hookrightarrow", "\u21aa", "\\hookrightarrow "),
  item("arrow.hookleftarrow", "\u21a9", "\\hookleftarrow "),
  item("arrow.Uparrow", "\u21d1", "\\Uparrow "),
  item("arrow.Downarrow", "\u21d3", "\\Downarrow "),
  item("arrow.updownarrow", "\u21d5", "\\Updownarrow "),
  item("arrow.nearrow", "\u2197", "\\nearrow "),
  item("arrow.searrow", "\u2198", "\\searrow "),
  item("arrow.nwarrow", "\u2196", "\\nwarrow "),
  item("arrow.swarrow", "\u2199", "\\swarrow "),
];

const MATH = [
  item("math.sum", "\u2211", "\\sum "),
  item("math.prod", "\u220f", "\\prod "),
  item("math.coprod", "\u2210", "\\coprod "),
  item("math.int", "\u222b", "\\int "),
  item("math.oint", "\u222e", "\\oint "),
  item("math.infty", "\u221e", "\\infty "),
  item("math.partial", "\u2202", "\\partial "),
  item("math.nabla", "\u2207", "\\nabla "),
  item("math.pm", "\u00b1", "\\pm "),
  item("math.mp", "\u2213", "\\mp "),
  item("math.times", "\u00d7", "\\times "),
  item("math.div", "\u00f7", "\\div "),
  item("math.cdot", "\u00b7", "\\cdot "),
  item("math.leq", "\u2264", "\\leq "),
  item("math.geq", "\u2265", "\\geq "),
  item("math.neq", "\u2260", "\\neq "),
  item("math.approx", "\u2248", "\\approx "),
  item("math.equiv", "\u2261", "\\equiv "),
  item("math.sim", "\u223c", "\\sim "),
  item("math.in", "\u2208", "\\in "),
  item("math.notin", "\u2209", "\\notin "),
  item("math.subset", "\u2282", "\\subset "),
  item("math.supset", "\u2283", "\\supset "),
  item("math.subseteq", "\u2286", "\\subseteq "),
  item("math.supseteq", "\u2287", "\\supseteq "),
  item("math.cup", "\u222a", "\\cup "),
  item("math.cap", "\u2229", "\\cap "),
  item("math.forall", "\u2200", "\\forall "),
  item("math.exists", "\u2203", "\\exists "),
  item("math.emptyset", "\u2205", "\\emptyset "),
  item("math.hbar", "\u210f", "\\hbar "),
  item("math.Re", "\u211c", "\\Re "),
  item("math.Im", "\u2111", "\\Im "),
  item("math.sqrt", "\u221a", "\\sqrt{}"),
  item("math.neg", "\u00ac", "\\neg "),
  item("math.wedge", "\u2227", "\\wedge "),
  item("math.vee", "\u2228", "\\vee "),
  item("math.oplus", "\u2295", "\\oplus "),
  item("math.otimes", "\u2297", "\\otimes "),
  item("math.circ", "\u2218", "\\circ "),
];

const MISC = [
  item("misc.degree", "\u00b0", "^{\\circ}"),
  item("misc.section", "\u00a7", "\\S "),
  item("misc.paragraph", "\u00b6", "\\P "),
  item("misc.dagger", "\u2020", "\\dag "),
  item("misc.ddagger", "\u2021", "\\ddag "),
  item("misc.ldots", "\u2026", "\\ldots "),
  item("misc.emdash", "\u2014", "---"),
  item("misc.endash", "\u2013", "--"),
  item("misc.copyright", "\u00a9", "\\copyright "),
  item("misc.registered", "\u00ae", "\\textregistered "),
  item("misc.trademark", "\u2122", "\\texttrademark "),
  item("misc.guillemotleft", "\u00ab", "\\guillemotleft "),
  item("misc.guillemotright", "\u00bb", "\\guillemotright "),
  item("misc.ldquo", "\u201c", "``"),
  item("misc.rdquo", "\u201d", "''"),
  item("misc.lsquo", "\u2018", "`"),
  item("misc.rsquo", "\u2019", "'"),
  item("misc.half", "\u00bd", "\\frac{1}{2}"),
  item("misc.quarter", "\u00bc", "\\frac{1}{4}"),
  item("misc.threequarters", "\u00be", "\\frac{3}{4}"),
  item("misc.square", "\u00b2", "^{2}"),
  item("misc.cube", "\u00b3", "^{3}"),
  item("misc.micro", "\u00b5", "\\mu "),
  item("misc.pound", "\u00a3", "\\pounds "),
];

const TEMPLATES = [
  template("tpl.section", "H", "\\section{}", "= "),
  template("tpl.bold", "B", "\\textbf{}", "**"),
  template("tpl.italic", "I", "\\emph{}", "__"),
  template("tpl.frac", "a/b", "\\frac{a}{b}", "$ frac(a, b) $"),
  template("tpl.sqrt", "sqrt", "\\sqrt{x}", "$ sqrt(x) $"),
  template("tpl.sum", "sum", "\\sum_{i=1}^{n} ", "$ sum_(i=1)^n $"),
  template("tpl.int", "int", "\\int_{a}^{b} ", "$ integral_a^b $"),
  template("tpl.matrix", "mat", "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}", "$ mat(a, b; c, d) $"),
  template("tpl.cases", "cases", "\\begin{cases} a & x > 0 \\\\ b & x \\le 0 \\end{cases}", "$ cases(a & x > 0, b & x <= 0) $"),
  template("tpl.align", "align", "\\begin{align}\n  a &= b \\\\\n  c &= d\n\\end{align}", "$ a &= b \\ c &= d $"),
  template("tpl.itemize", "list", "\\begin{itemize}\n  \\item \n\\end{itemize}", "- "),
  template("tpl.enumerate", "enum", "\\begin{enumerate}\n  \\item \n\\end{enumerate}", "+ "),
];

export const SYMBOL_CATEGORIES: SymbolCategory[] = [
  { id: "greek", titleKey: "symbols.greek", items: GREEK },
  { id: "arrows", titleKey: "symbols.arrows", items: ARROWS },
  { id: "math", titleKey: "symbols.math", items: MATH },
  { id: "misc", titleKey: "symbols.misc", items: MISC },
  { id: "templates", titleKey: "symbols.templates", items: TEMPLATES },
];

export function findSymbol(id: string): SymbolItem | null {
  for (const category of SYMBOL_CATEGORIES) {
    const found = category.items.find((entry) => entry.id === id);
    if (found) return found;
  }
  return null;
}
