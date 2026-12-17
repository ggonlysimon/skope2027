import {
  onAuthStateChanged,
  signInWithPopup,
  signOut,
  type User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  writeBatch,
  type Timestamp,
} from 'firebase/firestore';
import { auth, db, googleProvider, handleFirestoreError, OperationType } from './firebase';

type OrderStatusValue = 'pending' | 'confirmed' | 'rejected';

interface OrderRecord {
  id: string;
  tier: string;
  pkr: string;
  business: string;
  city: string;
  contact: string;
  tid: string;
  notes: string;
  status: OrderStatusValue;
  adminNote: string;
  createdAt?: Timestamp | { seconds: number } | null;
  updatedAt?: Timestamp | { seconds: number } | null;
}

interface OrderStatusRecord {
  orderId: string;
  tier: string;
  pkr: string;
  status: OrderStatusValue;
  adminNote: string;
}

const ADMIN_EMAIL = 'linksundas981@gmail.com';

const STATUS_LABELS: Record<OrderStatusValue, string> = {
  pending: 'Pending verification',
  confirmed: 'Confirmed',
  rejected: 'Not verified',
};

function generateOrderId(): string {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  const num = 10000 + (bytes[0] % 90000);
  return 'SKP-' + num;
}

function normalizeTid(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
}

function copyText(text: string, btn: HTMLButtonElement, defaultLabel: string, copiedLabel: string) {
  function done() {
    btn.textContent = copiedLabel;
    window.setTimeout(() => {
      btn.textContent = defaultLabel;
    }, 2000);
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(done);
  } else {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    done();
  }
}

function formatDate(ts: OrderRecord['createdAt']): string {
  if (!ts) return '';
  if (typeof (ts as Timestamp).toDate === 'function') {
    return (ts as Timestamp).toDate().toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  if (typeof (ts as { seconds: number }).seconds === 'number') {
    return new Date((ts as { seconds: number }).seconds * 1000).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }
  return '';
}

function initSkopeOrders() {
  const tierCards = document.querySelectorAll<HTMLButtonElement>('.tier-card');
  const orderForm = document.getElementById('order-form') as HTMLFormElement | null;
  const bizNameInput = document.getElementById('biz-name') as HTMLInputElement | null;
  const bizCityInput = document.getElementById('biz-city') as HTMLInputElement | null;
  const bizContactInput = document.getElementById('biz-contact') as HTMLInputElement | null;
  const bizTidInput = document.getElementById('biz-tid') as HTMLInputElement | null;
  const bizNotesInput = document.getElementById('biz-notes') as HTMLTextAreaElement | null;
  const formError = document.getElementById('form-error') as HTMLElement | null;
  const submitBtn = document.getElementById('submit-order') as HTMLButtonElement | null;
  const selectedTierLabel = document.getElementById('selected-tier-label') as HTMLElement | null;
  const selectedPriceLabel = document.getElementById('selected-price-label') as HTMLElement | null;
  const copyJcBtn = document.getElementById('copy-jc') as HTMLButtonElement | null;
  const orderConfirm = document.getElementById('order-confirm') as HTMLElement | null;
  const confirmTitle = document.getElementById('confirm-title') as HTMLElement | null;
  const confirmStatus = document.getElementById('confirm-status') as HTMLElement | null;
  const confirmBody = document.getElementById('confirm-body') as HTMLElement | null;
  const resetOrderBtn = document.getElementById('reset-order') as HTMLButtonElement | null;

  const lookupInput = document.getElementById('lookup-order-id') as HTMLInputElement | null;
  const lookupBtn = document.getElementById('lookup-btn') as HTMLButtonElement | null;
  const lookupResult = document.getElementById('lookup-result') as HTMLElement | null;

  const openAdminBtn = document.getElementById('open-admin') as HTMLButtonElement | null;
  const adminModal = document.getElementById('admin-modal') as HTMLElement | null;
  const closeAdminBtn = document.getElementById('close-admin') as HTMLButtonElement | null;
  const adminSignedOut = document.getElementById('admin-signed-out') as HTMLElement | null;
  const adminGoogleBtn = document.getElementById('admin-google-signin') as HTMLButtonElement | null;
  const adminWrongAccount = document.getElementById('admin-wrong-account') as HTMLElement | null;
  const adminWrongEmail = document.getElementById('admin-wrong-email') as HTMLElement | null;
  const adminSignoutWrong = document.getElementById('admin-signout-wrong') as HTMLButtonElement | null;
  const adminDashboard = document.getElementById('admin-dashboard') as HTMLElement | null;
  const adminSignoutBtn = document.getElementById('admin-signout') as HTMLButtonElement | null;
  const adminRefreshBtn = document.getElementById('admin-refresh') as HTMLButtonElement | null;
  const adminList = document.getElementById('admin-orders-list') as HTMLElement | null;
  const adminFilterBtns = document.querySelectorAll<HTMLButtonElement>('.admin-filter');

  if (
    !orderForm ||
    !bizNameInput ||
    !bizCityInput ||
    !bizContactInput ||
    !bizTidInput ||
    !bizNotesInput ||
    !formError ||
    !submitBtn ||
    !selectedTierLabel ||
    !selectedPriceLabel ||
    !copyJcBtn ||
    !orderConfirm ||
    !confirmTitle ||
    !confirmStatus ||
    !confirmBody ||
    !resetOrderBtn
  ) {
    return;
  }

  let activeTier = {
    tier: 'Starter One-Page',
    pkr: 'Rs 1,400',
  };

  let currentUser: User | null = null;
  let adminFilter: 'all' | OrderStatusValue = 'all';
  let loadedOrders: OrderRecord[] = [];

  function updateOrderSummary() {
    selectedTierLabel!.textContent = activeTier.tier;
    selectedPriceLabel!.textContent = activeTier.pkr;
  }

  function showStatusCard(statusDoc: OrderStatusRecord, business?: string) {
    confirmTitle!.textContent = 'Order ' + statusDoc.orderId;
    confirmStatus!.textContent = 'Status: ' + (STATUS_LABELS[statusDoc.status] || statusDoc.status);
    confirmStatus!.setAttribute('data-status', statusDoc.status);
    confirmBody!.textContent =
      statusDoc.tier +
      ' (' +
      statusDoc.pkr +
      ')' +
      (business ? ' for ' + business : '') +
      (statusDoc.adminNote ? ' · Note: ' + statusDoc.adminNote : '. We will confirm once your JazzCash TID is checked.');
    orderConfirm!.classList.add('visible');
  }

  async function fetchOrderStatus(orderId: string): Promise<OrderStatusRecord | null> {
    const cleanId = orderId.trim().toUpperCase();
    if (!/^[A-Z0-9_-]{4,32}$/.test(cleanId)) return null;
    const path = 'order_status/' + cleanId;
    try {
      const snap = await getDoc(doc(db, 'order_status', cleanId));
      if (!snap.exists()) return null;
      return snap.data() as OrderStatusRecord;
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path);
    }
  }

  tierCards.forEach((card) => {
    card.addEventListener('click', () => {
      tierCards.forEach((c) => {
        c.classList.remove('active');
        const actionEl = c.querySelector('.tier-action');
        if (actionEl) actionEl.textContent = 'Select tier';
      });
      card.classList.add('active');
      const actionEl = card.querySelector('.tier-action');
      if (actionEl) actionEl.textContent = 'Selected';
      activeTier = {
        tier: card.getAttribute('data-tier') || 'Starter One-Page',
        pkr: card.getAttribute('data-pkr') || 'Rs 1,400',
      };
      updateOrderSummary();
    });
  });

  copyJcBtn.addEventListener('click', () => {
    copyText('03253966799', copyJcBtn, 'Copy Number', 'Copied 03253966799');
  });

  orderForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const business = bizNameInput.value.trim().slice(0, 120);
    const city = bizCityInput.value.trim().slice(0, 80);
    const contact = bizContactInput.value.trim().slice(0, 120);
    const tid = normalizeTid(bizTidInput.value);
    const notes = bizNotesInput.value.trim().slice(0, 1000);

    if (!business || !city || contact.length < 3) {
      formError.textContent = 'Please enter your business name, city, and contact details.';
      formError.classList.add('visible');
      return;
    }

    if (!/^[A-Z0-9]{6,24}$/.test(tid)) {
      formError.textContent = 'Please pay via JazzCash first and enter a valid Transaction ID (6 to 24 letters or numbers).';
      formError.classList.add('visible');
      return;
    }

    formError.classList.remove('visible');
    submitBtn.disabled = true;
    submitBtn.textContent = 'Verifying & Sending...';

    const orderId = generateOrderId();

    try {
      const batch = writeBatch(db);
      const orderRef = doc(db, 'orders', orderId);
      const tidRef = doc(db, 'tids', tid);
      const statusRef = doc(db, 'order_status', orderId);

      batch.set(orderRef, {
        id: orderId,
        tier: activeTier.tier,
        pkr: activeTier.pkr,
        business,
        city,
        contact,
        tid,
        notes,
        status: 'pending',
        adminNote: '',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      batch.set(tidRef, {
        orderId,
        createdAt: serverTimestamp(),
      });

      batch.set(statusRef, {
        orderId,
        tier: activeTier.tier,
        pkr: activeTier.pkr,
        status: 'pending',
        adminNote: '',
        updatedAt: serverTimestamp(),
      });

      try {
        await batch.commit();
      } catch (err) {
        const errCode = (err as { code?: string })?.code || '';
        if (errCode === 'permission-denied' || errCode === 'already-exists') {
          formError.textContent = 'This JazzCash Transaction ID has already been submitted. Check your existing order ID or message us on Discord.';
          formError.classList.add('visible');
          return;
        }
        handleFirestoreError(err, OperationType.WRITE, 'orders/' + orderId);
      }

      // Send Discord webhook ping in background (non-blocking if webhook isn't configured yet)
      fetch('/api/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: orderId,
          tier: activeTier.tier,
          business,
          city,
          contact,
          tid,
          notes,
        }),
      }).catch(() => {
        // Discord notification is optional if webhook is unset; order is already saved in Firestore
      });

      try {
        localStorage.setItem('skope_last_order_id', orderId);
      } catch {
        // Ignore storage errors
      }

      if (lookupInput) lookupInput.value = orderId;

      showStatusCard(
        {
          orderId,
          tier: activeTier.tier,
          pkr: activeTier.pkr,
          status: 'pending',
          adminNote: '',
        },
        business
      );
      orderForm.reset();
    } catch {
      formError.textContent = 'Could not submit your order right now. Please try again or reach out on Discord.';
      formError.classList.add('visible');
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = 'Place Order';
    }
  });

  resetOrderBtn.addEventListener('click', () => {
    orderForm.reset();
    formError.classList.remove('visible');
    orderConfirm.classList.remove('visible');
    try {
      localStorage.removeItem('skope_last_order_id');
    } catch {
      // Ignore storage errors
    }
  });

  if (lookupBtn && lookupInput && lookupResult) {
    lookupBtn.addEventListener('click', async () => {
      const id = lookupInput.value.trim().toUpperCase();
      if (!id) {
        lookupResult.textContent = 'Enter your order ID (e.g. SKP-48219).';
        return;
      }
      lookupResult.textContent = 'Checking...';
      try {
        const statusDoc = await fetchOrderStatus(id);
        if (!statusDoc) {
          lookupResult.textContent = 'No order found for ' + id + '.';
          return;
        }
        lookupResult.textContent =
          statusDoc.orderId +
          ' · ' +
          statusDoc.tier +
          ' (' +
          statusDoc.pkr +
          ') — ' +
          (STATUS_LABELS[statusDoc.status] || statusDoc.status) +
          (statusDoc.adminNote ? ' (' + statusDoc.adminNote + ')' : '');
      } catch {
        lookupResult.textContent = 'Could not check status right now.';
      }
    });
  }

  // Restore last order status on load
  try {
    const lastId = localStorage.getItem('skope_last_order_id');
    if (lastId) {
      if (lookupInput) lookupInput.value = lastId;
      fetchOrderStatus(lastId)
        .then((statusDoc) => {
          if (statusDoc) showStatusCard(statusDoc);
        })
        .catch(() => {
          // Ignore silent restore errors
        });
    }
  } catch {
    // Ignore storage errors
  }

  // Admin Verification Panel
  async function isUserAdmin(user: User): Promise<boolean> {
    if (user.email === ADMIN_EMAIL && user.emailVerified) return true;
    try {
      const snap = await getDoc(doc(db, 'admins', user.uid));
      return snap.exists();
    } catch {
      return false;
    }
  }

  function renderAdminOrders() {
    if (!adminList) return;
    adminList.textContent = '';

    const filtered =
      adminFilter === 'all'
        ? loadedOrders
        : loadedOrders.filter((o) => o.status === adminFilter);

    if (filtered.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'admin-empty';
      empty.textContent = 'No orders in this view yet.';
      adminList.appendChild(empty);
      return;
    }

    filtered.forEach((order) => {
      const card = document.createElement('div');
      card.className = 'admin-order-card';

      const top = document.createElement('div');
      top.className = 'admin-order-top';

      const titleWrap = document.createElement('div');
      const idEl = document.createElement('strong');
      idEl.textContent = order.id + ' · ' + order.tier + ' (' + order.pkr + ')';
      const dateEl = document.createElement('div');
      dateEl.className = 'admin-order-meta';
      dateEl.textContent = formatDate(order.createdAt);
      titleWrap.appendChild(idEl);
      titleWrap.appendChild(dateEl);

      const statusText = document.createElement('span');
      statusText.className = 'admin-status-text';
      statusText.setAttribute('data-status', order.status);
      statusText.textContent = STATUS_LABELS[order.status] || order.status;

      top.appendChild(titleWrap);
      top.appendChild(statusText);

      const tidRow = document.createElement('div');
      tidRow.className = 'admin-tid-row';
      const tidLabel = document.createElement('span');
      tidLabel.textContent = 'JazzCash TID: ';
      const tidVal = document.createElement('strong');
      tidVal.textContent = order.tid;
      tidLabel.appendChild(tidVal);

      const copyTidBtn = document.createElement('button');
      copyTidBtn.type = 'button';
      copyTidBtn.className = 'btn-light admin-mini-btn';
      copyTidBtn.textContent = 'Copy TID';
      copyTidBtn.addEventListener('click', () => {
        copyText(order.tid, copyTidBtn, 'Copy TID', 'Copied');
      });

      tidRow.appendChild(tidLabel);
      tidRow.appendChild(copyTidBtn);

      const details = document.createElement('div');
      details.className = 'admin-order-details';
      details.textContent =
        order.business +
        ' (' +
        order.city +
        ') · Contact: ' +
        order.contact +
        (order.notes ? ' · Notes: ' + order.notes : '');

      const noteInput = document.createElement('input');
      noteInput.type = 'text';
      noteInput.className = 'admin-note-input';
      noteInput.placeholder = 'Optional note for client (e.g. Payment verified)';
      noteInput.maxLength = 300;
      noteInput.value = order.adminNote || '';

      const actions = document.createElement('div');
      actions.className = 'admin-order-actions';

      const confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = 'btn-dark admin-mini-btn';
      confirmBtn.textContent = order.status === 'confirmed' ? 'Update Confirmation' : 'Confirm Order';

      const rejectBtn = document.createElement('button');
      rejectBtn.type = 'button';
      rejectBtn.className = 'btn-light admin-mini-btn';
      rejectBtn.textContent = 'Reject';

      const pendingBtn = document.createElement('button');
      pendingBtn.type = 'button';
      pendingBtn.className = 'btn-light admin-mini-btn';
      pendingBtn.textContent = 'Mark Pending';

      async function setOrderStatus(newStatus: OrderStatusValue) {
        confirmBtn.disabled = true;
        rejectBtn.disabled = true;
        pendingBtn.disabled = true;
        const adminNote = noteInput.value.trim().slice(0, 300);

        try {
          const batch = writeBatch(db);
          batch.update(doc(db, 'orders', order.id), {
            status: newStatus,
            adminNote,
            updatedAt: serverTimestamp(),
          });
          batch.update(doc(db, 'order_status', order.id), {
            status: newStatus,
            adminNote,
            updatedAt: serverTimestamp(),
          });
          await batch.commit();
          order.status = newStatus;
          order.adminNote = adminNote;
          renderAdminOrders();
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, 'orders/' + order.id);
        } finally {
          confirmBtn.disabled = false;
          rejectBtn.disabled = false;
          pendingBtn.disabled = false;
        }
      }

      confirmBtn.addEventListener('click', () => setOrderStatus('confirmed'));
      rejectBtn.addEventListener('click', () => setOrderStatus('rejected'));
      pendingBtn.addEventListener('click', () => setOrderStatus('pending'));

      actions.appendChild(confirmBtn);
      actions.appendChild(rejectBtn);
      if (order.status !== 'pending') {
        actions.appendChild(pendingBtn);
      }

      card.appendChild(top);
      card.appendChild(tidRow);
      card.appendChild(details);
      card.appendChild(noteInput);
      card.appendChild(actions);

      adminList.appendChild(card);
    });
  }

  async function loadAdminOrders() {
    if (!adminList || !currentUser) return;
    adminList.textContent = 'Loading orders...';
    try {
      const q = query(collection(db, 'orders'), orderBy('createdAt', 'desc'), limit(50));
      const snap = await getDocs(q);
      loadedOrders = snap.docs.map((d) => d.data() as OrderRecord);
      renderAdminOrders();
    } catch (err) {
      adminList.textContent = 'Could not load orders.';
      handleFirestoreError(err, OperationType.LIST, 'orders');
    }
  }

  async function syncAdminPanel(user: User | null) {
    currentUser = user;
    if (!adminSignedOut || !adminWrongAccount || !adminDashboard) return;

    adminSignedOut.style.display = 'none';
    adminWrongAccount.style.display = 'none';
    adminDashboard.style.display = 'none';

    if (!user) {
      adminSignedOut.style.display = 'block';
      return;
    }

    const ok = await isUserAdmin(user);
    if (!ok) {
      if (adminWrongEmail) {
        adminWrongEmail.textContent = user.email || 'this account';
      }
      adminWrongAccount.style.display = 'block';
      return;
    }

    adminDashboard.style.display = 'block';
    loadAdminOrders();
  }

  if (openAdminBtn && adminModal) {
    openAdminBtn.addEventListener('click', () => {
      adminModal.classList.add('open');
      syncAdminPanel(currentUser);
    });
  }

  if (closeAdminBtn && adminModal) {
    closeAdminBtn.addEventListener('click', () => {
      adminModal.classList.remove('open');
    });
  }

  if (adminModal) {
    adminModal.addEventListener('click', (e) => {
      if (e.target === adminModal) {
        adminModal.classList.remove('open');
      }
    });
  }

  if (adminGoogleBtn) {
    adminGoogleBtn.addEventListener('click', async () => {
      await signInWithPopup(auth, googleProvider);
    });
  }

  if (adminSignoutBtn) {
    adminSignoutBtn.addEventListener('click', () => signOut(auth));
  }

  if (adminSignoutWrong) {
    adminSignoutWrong.addEventListener('click', () => signOut(auth));
  }

  if (adminRefreshBtn) {
    adminRefreshBtn.addEventListener('click', loadAdminOrders);
  }

  adminFilterBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      adminFilterBtns.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      adminFilter = (btn.getAttribute('data-filter') as 'all' | OrderStatusValue) || 'all';
      renderAdminOrders();
    });
  });

  onAuthStateChanged(auth, (user) => {
    currentUser = user;
    if (adminModal && adminModal.classList.contains('open')) {
      syncAdminPanel(user);
    }
  });

  updateOrderSummary();
}

initSkopeOrders();
