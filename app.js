const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const state = { user: null, products: [], kind: "all", q: "", config: null, dashboard: null, dashTab: "overview" };
const money = cents => (Number(cents || 0) / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
const esc = value => String(value ?? "").replace(/[&<>"']/g, ch => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[ch]));
const time = stamp => new Date(Number(stamp) * 1000).toLocaleDateString("pt-BR");
async function api(path, options = {}) {
  const response = await fetch(path, { credentials: "same-origin", ...options, headers: { ...(options.body instanceof FormData ? {} : { "content-type": "application/json" }), ...(options.headers || {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Erro ${response.status}`);
  return data;
}
let toastTimer;
function toast(message) {
  const el = $("#toast"); el.textContent = message; el.classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
}
function openModal(html, wide = false) {
  const modal = $(".modal"); modal.classList.toggle("modal-wide", wide);
  $("#modalContent").innerHTML = html; $("#modalBackdrop").classList.remove("hidden"); document.body.style.overflow = "hidden";
}
function closeModal() { $("#modalBackdrop").classList.add("hidden"); document.body.style.overflow = ""; }
function formatProduct(product) {
  const local = product.kind === "local";
  const featured = Number(product.featured_until || 0) > Math.floor(Date.now()/1000);
  const symbol = local ? "⌂" : "✦";
  const location = local && product.city ? `${esc(product.city)}${product.state ? ` · ${esc(product.state)}` : ""}` : "Entrega digital";
  return `<article class="product-card">
    <div class="product-visual ${local ? "local" : ""}"><span class="visual-symbol">${symbol}</span><div class="visual-chips">${featured ? `<span class="featured-chip">DESTAQUE</span>` : ""}<span class="kind-chip">${local ? "LOCAL / SERVIÇO" : "PRODUTO DIGITAL"}</span></div></div>
    <div class="product-content"><span class="product-category">${esc(product.category)}</span><h3 class="product-title">${esc(product.title)}</h3><p class="product-desc">${esc(product.description)}</p>
      <div class="product-bottom"><div class="product-price">${money(product.price_cents)}<small>${local ? location : "Arquivo com entrega após aprovação"}</small></div><button class="product-open" data-open-product="${esc(product.id)}" aria-label="Ver ${esc(product.title)}">↗</button></div>
      <div class="product-seller">Publicado por ${esc(product.seller_name || "Vendedor")}</div>
    </div></article>`;
}
function renderProducts() {
  const filtered = state.products.filter(p => state.kind === "all" || p.kind === state.kind);
  $("#productGrid").innerHTML = filtered.map(formatProduct).join("");
  $("#emptyState").classList.toggle("hidden", filtered.length !== 0);
  $("#marketStatus").textContent = filtered.length ? `${filtered.length} ${filtered.length === 1 ? "oferta encontrada" : "ofertas encontradas"} · informações publicadas pelos vendedores` : "Vitrine sem ofertas para este filtro.";
}
async function loadProducts() {
  $("#marketStatus").textContent = "Atualizando vitrine...";
  try {
    const params = new URLSearchParams(); if (state.q) params.set("q", state.q);
    const data = await api(`/api/products?${params}`); state.products = data.products || []; renderProducts();
  } catch (error) { $("#marketStatus").textContent = "Não foi possível carregar a vitrine. Atualize a página."; toast(error.message); }
}
async function loadConfig() { try { state.config = await api("/api/config"); } catch { state.config = {}; } }
async function loadMe() {
  try { const data = await api("/api/me"); state.user = data.user; }
  catch { state.user = null; }
  const login = $("#loginBtn");
  if (state.user) { login.textContent = state.user.name.split(" ")[0]; login.title = "Abrir meu painel"; }
  else { login.textContent = "Entrar"; login.title = "Entrar na conta"; }
}
function openAuth(mode = "login") {
  const isRegister = mode === "register";
  openModal(`<div class="eyebrow"><span class="eyebrow-line"></span> SEU ESPAÇO NA VÉRTICE</div>
    <h2 id="modalTitle">${isRegister ? "Comece pelo seu cadastro." : "Entre para continuar."}</h2>
    <p class="modal-subtitle">${isRegister ? "Crie seu acesso para publicar ofertas, receber contatos e acompanhar seus pedidos." : "Acesse seu painel de vendas e gerencie suas ofertas."}</p>
    <form id="authForm"><div class="field ${isRegister ? "" : "hidden"}" id="nameField"><label for="authName">NOME</label><input id="authName" name="name" autocomplete="name" placeholder="Como podemos chamar você?" ${isRegister ? "required" : ""}></div>
      <div class="field"><label for="authEmail">E-MAIL</label><input id="authEmail" name="email" type="email" required autocomplete="email" placeholder="voce@email.com"></div>
      <div class="field"><label for="authPassword">SENHA</label><input id="authPassword" name="password" type="password" required minlength="10" autocomplete="${isRegister ? "new-password" : "current-password"}" placeholder="${isRegister ? "Pelo menos 10 caracteres" : "Sua senha"}"></div>
      ${isRegister ? `<div class="field"><label for="ownerCode">CÓDIGO DO PROPRIETÁRIO (OPCIONAL)</label><input id="ownerCode" name="owner_code" type="password" autocomplete="off" placeholder="Somente para o administrador"><small>Use apenas se o administrador configurou um código de ativação.</small></div><div class="notice">Ao criar sua conta, você declara que leu os <a href="/termos.html" target="_blank">Termos</a> e a <a href="/privacidade.html" target="_blank">Política de Privacidade</a>.</div>` : ""}
      <button class="btn btn-primary form-submit" type="submit">${isRegister ? "Criar minha conta" : "Entrar na Vértice"} <span>↗</span></button>
    </form><p class="form-foot">${isRegister ? "Já tem uma conta?" : "Ainda não tem conta?"} <button class="form-switch" id="authSwitch">${isRegister ? "Entrar" : "Criar cadastro"}</button></p>`);
  if (!isRegister) $("#nameField").classList.add("hidden");
  $("#authSwitch").addEventListener("click", () => openAuth(isRegister ? "login" : "register"));
  $("#authForm").addEventListener("submit", async event => {
    event.preventDefault();
    const form = new FormData(event.currentTarget); const button = $("button[type=submit]", event.currentTarget); button.disabled = true; button.textContent = "Processando...";
    try {
      const data = await api(isRegister ? "/api/register" : "/api/login", { method:"POST", body: JSON.stringify(Object.fromEntries(form.entries())) });
      state.user = data.user; await loadMe(); closeModal(); toast(isRegister ? "Conta criada com sucesso." : "Bem-vindo de volta.");
      await openDashboard();
    } catch (error) { toast(error.message); button.disabled = false; button.textContent = isRegister ? "Criar minha conta ↗" : "Entrar na Vértice ↗"; }
  });
}
async function requireLogin(next) {
  if (!state.user) { openAuth("register"); return; }
  await next();
}
function openProductForm() {
  const feePercent = (((state.config?.fee_bps || 800) / 100).toLocaleString("pt-BR"));
  openModal(`<div class="eyebrow"><span class="eyebrow-line"></span> PUBLICAR OFERTA</div><h2 id="modalTitle">Coloque seu negócio na vitrine.</h2><p class="modal-subtitle">Cadastre uma oferta clara. Produtos digitais precisam incluir o arquivo que será entregue após a confirmação do pagamento.</p>
  <form id="productForm"><div class="form-grid">
    <div class="field full"><label for="pTitle">NOME DA OFERTA</label><input id="pTitle" name="title" required minlength="4" maxlength="90" placeholder="Ex.: Kit de identidade visual editável"></div>
    <div class="field"><label for="pKind">TIPO DE OFERTA</label><select id="pKind" name="kind"><option value="digital">Produto digital</option><option value="local">Produto físico ou serviço local</option></select></div>
    <div class="field"><label for="pCategory">CATEGORIA</label><select id="pCategory" name="category"><option>Educação</option><option>Design e criação</option><option>Tecnologia</option><option>Casa e manutenção</option><option>Beleza e bem-estar</option><option>Alimentação</option><option>Vestuário e acessórios</option><option>Serviços profissionais</option><option>Artes e produtos autorais</option><option>Outros</option></select></div>
    <div class="field"><label for="pPrice">PREÇO (R$)</label><input id="pPrice" name="price" type="number" min="0.50" max="50000" step="0.01" required placeholder="29,90"></div>
    <div class="field full"><label for="pDescription">DESCRIÇÃO</label><textarea id="pDescription" name="description" required minlength="15" maxlength="3000" placeholder="Explique o que a pessoa recebe, para quem serve e como funciona."></textarea><small>Descreva o que será realmente entregue. Não publique promessas de renda garantida.</small></div>
    <div id="digitalFields" class="field full"><label for="pFile">ARQUIVO DIGITAL</label><input id="pFile" name="file" type="file" accept=".pdf,.zip,.epub,.mp3,.mp4,.png,.jpg,.jpeg,.webp,.doc,.docx,.xlsx,.pptx"><small>Máximo ${esc(state.config?.max_upload_mb || 20)} MB. O download será liberado após a confirmação do Mercado Pago.</small></div>
    <div id="localFields" class="field full hidden"><div class="form-grid"><div class="field"><label for="pCity">CIDADE</label><input id="pCity" name="city" maxlength="70" placeholder="Ex.: Sete Lagoas"></div><div class="field"><label for="pState">UF</label><input id="pState" name="state" maxlength="2" placeholder="MG"></div><div class="field full"><label for="pWhatsapp">WHATSAPP COM DDD</label><input id="pWhatsapp" name="whatsapp" inputmode="tel" placeholder="31999999999"><small>Informe DDD e número; o sistema acrescenta o código do Brasil quando necessário. Será usado para facilitar o contato sobre a oferta.</small></div></div></div>
  </div><div class="notice">Nas vendas online elegíveis feitas pelo checkout da Vértice, a comissão da plataforma é de <strong>${feePercent}%</strong> sobre o preço anunciado; o Mercado Pago também cobra suas próprias tarifas. O valor é descontado automaticamente no split. Contatos e pagamentos combinados fora do checkout não geram comissão automática. Para receber pagamentos online, conecte sua conta Mercado Pago. Sem conexão, ofertas locais ainda podem receber pedidos de contato direto.</div><button class="btn btn-primary form-submit" type="submit">Publicar oferta <span>↗</span></button></form>` , true);
  const kind = $("#pKind");
  const toggleKind = () => { const local = kind.value === "local"; $("#localFields").classList.toggle("hidden", !local); $("#digitalFields").classList.toggle("hidden", local); $("#pFile").required = !local; $("#pCity").required = local; $("#pState").required = local; $("#pWhatsapp").required = local; };
  kind.addEventListener("change",toggleKind); toggleKind();
  $("#productForm").addEventListener("submit", async event => {
    event.preventDefault(); const form = event.currentTarget; const button = $("button[type=submit]",form); button.disabled = true; button.textContent = "Publicando...";
    try { const data = await api("/api/products", { method:"POST", body:new FormData(form) }); closeModal(); toast("Oferta publicada na vitrine."); await loadProducts(); await openDashboard(); }
    catch (error) { toast(error.message); button.disabled = false; button.textContent = "Publicar oferta ↗"; }
  });
}
function openLeadForm(product) {
  openModal(`<div class="eyebrow"><span class="eyebrow-line"></span> CONTATO COM O VENDEDOR</div><h2 id="modalTitle">Peça informações sobre esta oferta.</h2><p class="modal-subtitle">${esc(product.title)} · ${esc(product.city || "Atendimento local")}</p>
    <form id="leadForm"><input type="hidden" name="product_id" value="${esc(product.id)}"><div class="field"><label for="leadName">SEU NOME</label><input id="leadName" name="name" required minlength="2" maxlength="80" placeholder="Nome e sobrenome"></div><div class="field"><label for="leadPhone">WHATSAPP COM DDD</label><input id="leadPhone" name="phone" required inputmode="tel" minlength="10" placeholder="31999999999"><small>Informe DDD e número, sem espaços.</small></div><div class="field"><label for="leadMessage">O QUE VOCÊ PRECISA?</label><textarea id="leadMessage" name="message" minlength="5" maxlength="1000" required placeholder="Conte brevemente como o vendedor pode ajudar."></textarea></div><button class="btn btn-primary form-submit" type="submit">Enviar pedido de contato ↗</button><p class="form-foot">Seus dados serão enviados ao vendedor desta oferta para responder à solicitação.</p></form>`);
  $("#leadForm").addEventListener("submit", async event => { event.preventDefault(); const form = new FormData(event.currentTarget); const button = $("button[type=submit]",event.currentTarget); button.disabled = true; button.textContent = "Enviando...";
    try { await api("/api/leads",{ method:"POST", body:JSON.stringify(Object.fromEntries(form.entries())) }); closeModal(); toast("Contato enviado. O vendedor poderá falar com você."); }
    catch(error){ toast(error.message); button.disabled = false; button.textContent = "Enviar pedido de contato ↗"; }
  });
}
function openProduct(product) {
  if (!product) return;
  const local = product.kind === "local";
  const location = local ? `${product.city || "Local"}${product.state ? ` · ${product.state}` : ""}` : "Entrega digital após aprovação do pagamento";
  const whatsapp = product.whatsapp ? `https://wa.me/${encodeURIComponent(product.whatsapp)}?text=${encodeURIComponent(`Olá! Vi sua oferta "${product.title}" na Vértice e gostaria de mais informações.`)}` : null;
  const buy = product.checkout_available ? `<div class="field full"><label for="checkoutEmail">E-MAIL DO COMPRADOR</label><input id="checkoutEmail" type="email" required maxlength="190" value="${esc(state.user?.email || "")}" placeholder="voce@email.com"><small>Usado para identificar o pedido no checkout. A confirmação é exibida nesta página após o pagamento.</small></div><button class="btn btn-primary" id="buyProduct">${local ? "Comprar pelo Mercado Pago" : "Comprar e receber arquivo"} ↗</button>` : "";
  const contact = local ? `<button class="btn btn-outline" id="contactSeller">Solicitar contato</button>${whatsapp ? `<a class="btn btn-outline" href="${whatsapp}" target="_blank" rel="noopener">Abrir WhatsApp ↗</a>` : ""}` : "";
  const unavailable = !product.checkout_available && !local ? `<div class="notice warn">O vendedor ainda não conectou o Mercado Pago. O checkout desta oferta não está habilitado.</div>` : "";
  openModal(`<div class="eyebrow"><span class="eyebrow-line"></span> ${local ? "OFERTA LOCAL" : "PRODUTO DIGITAL"}</div><h2 id="modalTitle">${esc(product.title)}</h2><div class="detail-meta"><span>${esc(product.category)}</span><span>${location}</span><span>Por ${esc(product.seller_name || "Vendedor")}</span></div><div class="detail-price">${money(product.price_cents)}</div><p class="modal-subtitle" style="white-space:pre-wrap">${esc(product.description)}</p>${unavailable}<div class="detail-actions">${buy}${contact}</div><p class="form-foot">A Vértice não verifica automaticamente a qualidade ou disponibilidade de cada oferta. Confira os detalhes com o vendedor antes de concluir.</p>`);
  if (local) $("#contactSeller")?.addEventListener("click", () => openLeadForm(product));
  $("#buyProduct")?.addEventListener("click", async () => {
    const email = $("#checkoutEmail")?.value.trim();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { toast("Informe um e-mail válido."); return; }
    const button = $("#buyProduct"); button.disabled = true; button.textContent = "Criando checkout...";
    try { const data = await api("/api/checkout",{method:"POST",body:JSON.stringify({product_id:product.id,email})}); window.location.href = data.checkout_url; }
    catch(error){ toast(error.message); button.disabled = false; button.textContent = "Tentar novamente"; }
  });
}
function dashboardTemplate(data) {
  const summary = data.summary || {};
  const tabs = `<div class="dashboard-tabs"><button class="dash-tab ${state.dashTab === "overview" ? "active" : ""}" data-dash-tab="overview">Resumo</button><button class="dash-tab ${state.dashTab === "products" ? "active" : ""}" data-dash-tab="products">Minhas ofertas</button><button class="dash-tab ${state.dashTab === "leads" ? "active" : ""}" data-dash-tab="leads">Contatos (${(data.leads || []).length})</button><button class="dash-tab ${state.dashTab === "orders" ? "active" : ""}" data-dash-tab="orders">Pedidos</button>${state.user.role === "admin" ? `<button class="dash-tab ${state.dashTab === "moderation" ? "active" : ""}" data-dash-tab="moderation">Moderação</button>` : ""}</div>`;
  let content = "";
  if (state.dashTab === "overview") {
    const revenueLabel = state.user.role === "admin" ? "Valor bruto das vendas próprias" : "Valor bruto das vendas";
    content = `<div class="stats-grid"><div class="stat-box"><small>${revenueLabel}</small><b>${money(summary.gross_cents)}</b></div><div class="stat-box"><small>Pedidos pagos</small><b>${Number(summary.total_orders || 0)}</b></div><div class="stat-box"><small>Ofertas publicadas</small><b>${(data.products || []).length}</b></div></div>
      ${state.user.role === "admin" && data.platform ? `<div class="notice">Comissões de vendas de terceiros: <strong>${money(data.platform.commission_cents)}</strong>. Impulsionamentos vendidos: <strong>${money(data.platform.boost_cents)}</strong> (${Number(data.platform.boost_orders || 0)} pedidos). São valores brutos registrados, não lucro líquido após impostos, custos e tarifas.</div>` : ""}
      <div class="notice ${state.user.mp_user_id || state.user.role === "admin" ? "" : "warn"}">${state.user.role === "admin" ? "Sua conta de recebimento da plataforma é configurada por quem administra o deploy." : state.user.mp_user_id ? "Mercado Pago conectado. O pagamento online pode ser ativado para suas ofertas." : "Conecte sua conta Mercado Pago para receber pagamentos online e habilitar a comissão automática da plataforma nas suas vendas."}</div>
      <div class="detail-actions"><button class="btn btn-primary" id="newProductBtn">+ Publicar oferta</button><a class="btn btn-outline" href="/api/mp/connect">${state.user.mp_user_id ? "Reconectar Mercado Pago" : state.user.role === "admin" ? "Conectar recebimento próprio" : "Conectar Mercado Pago"} ↗</a></div>
      <p class="form-foot">Comissão padrão da plataforma: ${((state.config?.fee_bps || 800)/100).toLocaleString("pt-BR")}% sobre o preço anunciado em vendas elegíveis de outros vendedores. O Mercado Pago também desconta suas próprias tarifas. Na venda de produtos próprios do administrador, o recebimento ocorre diretamente na conta da plataforma.</p>`;
  } else if (state.dashTab === "products") {
    content = `<div class="detail-actions" style="margin-bottom:14px"><button class="btn btn-primary" id="newProductBtn">+ Nova oferta</button></div>${(data.products || []).length ? data.products.map(p=>`<div class="dash-row"><div><b>${esc(p.title)}</b><small>${p.kind === "digital" ? "Digital" : "Local"} · ${money(p.price_cents)} · ${time(p.created_at)}</small></div><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;justify-content:flex-end"><span class="kind-chip">${esc(p.status)}</span>${Number(p.featured_until || 0) > Math.floor(Date.now()/1000) ? `<span class="featured-chip">EM DESTAQUE</span>` : (state.user.role !== "admin" && state.config?.owner_checkout_configured && p.status === "published" ? `<button class="btn btn-outline" data-boost-product="${esc(p.id)}">Destacar · ${money(state.config.boost_price_cents || 990)}</button>` : "")}<button class="btn btn-outline" data-product-toggle="${esc(p.id)}" data-next-status="${p.status === "published" ? "paused" : "published"}">${p.status === "published" ? "Pausar" : "Reativar"}</button></div></div>`).join("") : `<p class="modal-subtitle">Você ainda não publicou nenhuma oferta.</p>`}`;
  } else if (state.dashTab === "leads") {
    content = (data.leads || []).length ? data.leads.map(l=>`<div class="lead-card"><div style="display:flex;justify-content:space-between;gap:8px"><strong>${esc(l.customer_name)}</strong><small>${time(l.created_at)}</small></div><p><b>${esc(l.product_title)}</b><br>${esc(l.message)}</p><div class="detail-actions"><a class="btn btn-outline" href="https://wa.me/${encodeURIComponent(l.customer_phone)}?text=${encodeURIComponent(`Olá ${l.customer_name}, recebi seu contato pela Vértice.`)}" target="_blank" rel="noopener">Responder no WhatsApp ↗</a><button class="btn btn-outline" data-lead-status="${esc(l.id)}" data-status="contacted">Marcar respondido</button></div><small>Status: ${esc(l.status)}</small></div>`).join("") : `<p class="modal-subtitle">Os pedidos de contato enviados para suas ofertas aparecerão aqui.</p>`;
  } else if (state.dashTab === "orders") {
    content = (data.orders || []).length ? data.orders.map(o=>`<div class="dash-row"><div><b>${esc(o.product_title)}</b><small>${time(o.created_at)} · ${money(o.price_cents)}</small></div><span class="kind-chip">${esc(o.status === "approved" ? "Pago" : o.status === "pending" ? "Pendente" : o.status)}</span></div>`).join("") : `<p class="modal-subtitle">Seus pedidos aparecerão aqui depois que alguém iniciar um checkout.</p>`;
  } else if (state.dashTab === "moderation" && state.user.role === "admin") {
    content = (data.admin_products || []).length ? data.admin_products.map(p=>`<div class="dash-row"><div><b>${esc(p.title)}</b><small>${esc(p.seller_name)} · ${p.kind === "digital" ? "Digital" : "Local"} · ${money(p.price_cents)} · ${esc(p.city || "")}</small></div><div style="display:flex;align-items:center;gap:7px"><span class="kind-chip">${esc(p.status)}</span><button class="btn btn-outline" data-product-toggle="${esc(p.id)}" data-next-status="${p.status === "published" ? "paused" : "published"}">${p.status === "published" ? "Pausar" : "Reativar"}</button></div></div>`).join("") : `<p class="modal-subtitle">Nenhuma oferta de vendedor para revisar.</p>`;
  }
  return `<div class="eyebrow"><span class="eyebrow-line"></span> PAINEL DO VENDEDOR</div><h2 id="modalTitle">Olá, ${esc(state.user.name.split(" ")[0])}.</h2><p class="modal-subtitle">Acompanhe seu negócio. Vendas e contatos são métricas diferentes.</p>${tabs}<div id="dashboardContent">${content}</div><div style="display:flex;justify-content:space-between;align-items:center;margin-top:22px"><span class="form-foot">Conta: ${esc(state.user.email)}</span><button class="form-switch" id="logoutBtn">Sair da conta</button></div>`;
}
async function openDashboard() {
  if (!state.user) { openAuth("login"); return; }
  try { state.dashboard = await api("/api/dashboard"); }
  catch(error) { toast(error.message); return; }
  openModal(dashboardTemplate(state.dashboard), true);
  $$("[data-dash-tab]").forEach(button => button.addEventListener("click", () => { state.dashTab = button.dataset.dashTab; openDashboard(); }));
  $("#newProductBtn")?.addEventListener("click",openProductForm);
  $("#logoutBtn")?.addEventListener("click",async()=>{try{await api("/api/logout",{method:"POST",body:"{}"});state.user=null;await loadMe();closeModal();toast("Você saiu da sua conta.");}catch(error){toast(error.message);}});
  $$('[data-lead-status]').forEach(button=>button.addEventListener("click",async()=>{try{await api(`/api/leads/${button.dataset.leadStatus}`,{method:"PATCH",body:JSON.stringify({status:button.dataset.status})});toast("Contato atualizado.");await openDashboard();}catch(error){toast(error.message);}}));
  $$('[data-product-toggle]').forEach(button=>button.addEventListener("click",async()=>{try{await api(`/api/products/${button.dataset.productToggle}`,{method:"PATCH",body:JSON.stringify({status:button.dataset.nextStatus})});toast(button.dataset.nextStatus === "paused" ? "Oferta pausada." : "Oferta reativada.");await loadProducts();await openDashboard();}catch(error){toast(error.message);}}));
  $$('[data-boost-product]').forEach(button=>button.addEventListener("click",async()=>{button.disabled=true;button.textContent="Preparando...";try{const data=await api("/api/boost",{method:"POST",body:JSON.stringify({product_id:button.dataset.boostProduct})});window.location.href=data.checkout_url;}catch(error){toast(error.message);button.disabled=false;button.textContent=`Destacar · ${money(state.config?.boost_price_cents || 990)}`;}}));
}
function attachEvents() {
  $("#year").textContent = new Date().getFullYear();
  $("#modalClose").addEventListener("click",closeModal);
  $("#modalBackdrop").addEventListener("click",event=>{if(event.target.id==="modalBackdrop")closeModal();});
  document.addEventListener("keydown",event=>{if(event.key==="Escape")closeModal();});
  $("#loginBtn").addEventListener("click",()=>state.user?openDashboard():openAuth("login"));
  const startSelling=()=>requireLogin(openProductForm);
  ["#openSellerBtn","#heroSellBtn","#bandSellBtn","#emptySellBtn"].forEach(sel=>$(sel)?.addEventListener("click",startSelling));
  $("#refreshBtn").addEventListener("click",loadProducts);
  $("#searchInput").addEventListener("input",event=>{state.q=event.target.value.trim();clearTimeout(window.__searchTimer);window.__searchTimer=setTimeout(loadProducts,250);});
  $$(".filter").forEach(button=>button.addEventListener("click",()=>{$$(".filter").forEach(b=>b.classList.toggle("active",b===button));state.kind=button.dataset.kind;renderProducts();}));
  $("#productGrid").addEventListener("click",event=>{const button=event.target.closest("[data-open-product]");if(button)openProduct(state.products.find(p=>p.id===button.dataset.openProduct));});
}
async function init() {
  attachEvents(); await Promise.all([loadMe(),loadConfig()]); await loadProducts();
  const params = new URLSearchParams(location.search);
  if (params.has("mp")) { const status=params.get("mp"); toast(status==="connected"?"Mercado Pago conectado com sucesso.":status==="already-linked"?"Esta conta Mercado Pago já está vinculada a outro perfil Vértice.":"Não foi possível conectar o Mercado Pago. Confira a configuração."); history.replaceState({},"",location.pathname); }
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(()=>{});
}
init();
