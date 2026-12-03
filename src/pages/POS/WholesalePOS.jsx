import React, { useState, useEffect, useRef } from 'react';
import { useWorkspaceState } from '../../hooks/useWorkspaceState';
import { useWorkspacePageActive } from '../../components/layout/WorkspacePages';
import { useBusiness } from '../../context/BusinessContext';
import { useNotification } from '../../context/NotificationContext';
import { formatCurrency, calculateWholesaleItemPrice, calculateDocumentTotals, formatDate } from '../../lib/formatters';
import { createInvoicePDFFile, generateInvoicePDF, printInvoiceDocument } from '../../lib/pdfGenerator';
import { buildWhatsAppInvoiceMessage, buildWhatsAppReservationMessage, shareWhatsAppContent } from '../../lib/exportUtils';
import { getTransitGroupLineId, isTransitGroupLine } from '../../lib/transitLineUtils';
import CustomerHeader from '../../components/pos/CustomerHeader';
import ProductSearchGrid from '../../components/pos/ProductSearchGrid';
import PosCart from '../../components/pos/PosCart';
import PaymentModal from '../../components/pos/PaymentModal';
import MarginOverrideModal from '../../components/pos/MarginOverrideModal';
import ReturnPicker from '../../components/pos/ReturnPicker';
import { exchangeCartTotals, exchangeDisplayDocument, makeReturnCartLine, outgoingSubtotal } from '../../lib/posReturns';

const DEFAULT_BILL = { id: 1, label: 'Bill 1', items: [], customer: null, docType: 'sales_invoice', discount: 0, source_reserved_doc_id: null };

export default function WholesalePOS() {
  const isPageActive = useWorkspacePageActive();
  const {
    postSalesDocument,
    saveCustomer,
    companySettings,
    salesDocuments,
    cancelReservation,
    customers,
    products = [],
    stockBalances = {}
  } = useBusiness();

  const { notifySuccess, notifyError, notifyWarning } = useNotification();

  // Multi-tab Bills state persisted in localStorage
  const [tabs, setTabs] = useState(() => {
    const saved = localStorage.getItem('gs_wholesale_pos_tabs');
    if (saved) {
      try {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      } catch (e) {}
    }
    return [DEFAULT_BILL];
  });

  const [activeTabId, setActiveTabId] = useState(() => {
    const saved = localStorage.getItem('gs_wholesale_pos_active_tab_id');
    return saved ? Number(saved) : 1;
  });

  // Persist bills whenever tabs change
  useEffect(() => {
    localStorage.setItem('gs_wholesale_pos_tabs', JSON.stringify(tabs));
  }, [tabs]);

  useEffect(() => {
    localStorage.setItem('gs_wholesale_pos_active_tab_id', String(activeTabId));
  }, [activeTabId]);

  const currentTab = tabs.find(t => t.id === activeTabId) || tabs[0] || DEFAULT_BILL;

  // Modals
  const [isPaymentOpen, setIsPaymentOpen] = useState(false);
  const [isReturnOpen, setIsReturnOpen] = useState(false);
  const submittingRef = useRef(false);
  const [completedSaleDoc, setCompletedSaleDoc] = useState(null);
  const [completedReservationDoc, setCompletedReservationDoc] = useState(null);
  const [isSharingInvoice, setIsSharingInvoice] = useState(false);
  const [isSharingReservation, setIsSharingReservation] = useState(false);
  const [isMarginOverrideOpen, setIsMarginOverrideOpen] = useState(false);
  const [pendingLowMarginItems, setPendingLowMarginItems] = useState([]);
  const [isAddCustomerOpen, setIsAddCustomerOpen] = useWorkspaceState('pos:isAddCustomerOpen', false);
  const [isSavingCustomer, setIsSavingCustomer] = useState(false);
  const savingCustomerRef = useRef(false);
  const [isReservationsModalOpen, setIsReservationsModalOpen] = useWorkspaceState('pos:isReservationsModalOpen', false);
  const [isCreateReservationOpen, setIsCreateReservationOpen] = useWorkspaceState('pos:isCreateReservationOpen', false);
  const [reservationForm, setReservationForm] = useWorkspaceState('pos:reservationForm', {
    reservation_source: 'on_hand',
    customer_name: '',
    customer_phone: '',
    advance_amount: '',
    payment_method: 'cash',
    cheque_no: '',
    cheque_date: new Date().toISOString().slice(0, 10),
    cheque_bank: '',
    cheque_branch: '',
    notes: ''
  });
  const [newCustomerForm, setNewCustomerForm] = useWorkspaceState('pos:newCustomerForm', {
    business_name: '', contact_person: '', phone: '', price_tier: 'Dealer', credit_limit: 500000, credit_days: 30
  });

  const effectiveCartDiscount = currentTab.discount_type === 'percent'
    ? Number(((outgoingSubtotal(currentTab.items) * (Number(currentTab.discount_value) || 0)) / 100).toFixed(2))
    : (Number(currentTab.discount) || 0);

  const hasReturns = currentTab.items.some(item => item.is_return);
  const totals = hasReturns ? exchangeCartTotals(currentTab.items, effectiveCartDiscount)
    : calculateDocumentTotals(currentTab.items, effectiveCartDiscount, 0);

  const requireWholesaleCustomer = () => {
    if (currentTab.customer?.id) return true;
    notifyWarning('Select a wholesale customer before continuing.');
    return false;
  };

  const handleShareCompletedInvoice = async () => {
    if (!completedSaleDoc || isSharingInvoice) return;
    const phone = completedSaleDoc.customer?.whatsapp || completedSaleDoc.customer?.phone || completedSaleDoc.customer_phone;
    if (!phone) {
      notifyError('Add a WhatsApp or phone number for this customer first.');
      return;
    }
    setIsSharingInvoice(true);
    try {
      const file = createInvoicePDFFile(completedSaleDoc, companySettings, completedSaleDoc.customer, 'A4', products);
      const result = await shareWhatsAppContent({
        phone,
        title: `Invoice ${completedSaleDoc.doc_no || ''}`.trim(),
        text: buildWhatsAppInvoiceMessage(completedSaleDoc, companySettings.business_name),
        file
      });
      if (result.method === 'download-and-whatsapp') {
        notifySuccess('Invoice PDF downloaded. Attach it in the WhatsApp chat that just opened.');
      }
    } catch (error) {
      if (error?.name !== 'AbortError') notifyError(error.message || 'Could not share this invoice.');
    } finally {
      setIsSharingInvoice(false);
    }
  };

  const handleShareCompletedReservation = async () => {
    if (!completedReservationDoc || isSharingReservation) return;
    const phone = completedReservationDoc.customer?.whatsapp || completedReservationDoc.customer?.phone || completedReservationDoc.customer_phone;
    if (!phone) {
      notifyError('Add a WhatsApp or phone number for this customer first.');
      return;
    }
    setIsSharingReservation(true);
    try {
      const file = createInvoicePDFFile(completedReservationDoc, companySettings, completedReservationDoc.customer, 'A4', products);
      const result = await shareWhatsAppContent({
        phone,
        title: `Reservation ${completedReservationDoc.doc_no || ''}`.trim(),
        text: buildWhatsAppReservationMessage(completedReservationDoc, companySettings.business_name),
        file
      });
      if (result.method === 'download-and-whatsapp') {
        notifySuccess('Reservation PDF downloaded. Attach it in the WhatsApp chat that just opened.');
      }
    } catch (error) {
      if (error?.name !== 'AbortError') notifyError(error.message || 'Could not share this reservation.');
    } finally {
      setIsSharingReservation(false);
    }
  };

  // Active Open Customer Reservations
  const openReservations = salesDocuments.filter(d =>
    (d.doc_type === 'reserved_order' || d.doc_type === 'sales_order') &&
    (d.status === 'reserved' || d.payment_status === 'reserved')
  );
  const getIncomingReservationQty = (document) => (document.items || []).reduce(
    (sum, item) => sum + (Number(item.reserved_in_transit_qty) || 0),
    0
  );

  const handleQuickCash = () => {
    if (totals.grand_total < 0) { notifyWarning('Use Offset for a negative return total, or add replacements.'); return; }
    if (currentTab.items.length === 0) {
      notifyWarning('Add products to the bill first');
      return;
    }
    if (!requireWholesaleCustomer()) return;
    handleCompleteSale({
      payment_lines: [{ method: 'cash', amount: totals.grand_total, currency: 'LKR' }],
      cheque_details: null,
      notes: 'Quick Cash Sale'
    }).catch(() => {});
  };

  const handleQuickCredit = () => {
    if (totals.grand_total < 0) { notifyWarning('Use Offset for a negative return total, or add replacements.'); return; }
    if (currentTab.items.length === 0) {
      notifyWarning('Add products to the bill first');
      return;
    }
    if (!requireWholesaleCustomer()) return;
    handleCompleteSale({
      payment_lines: [{ method: 'credit', amount: totals.grand_total, currency: 'LKR' }],
      cheque_details: null,
      notes: 'Credit / Pay Later Sale'
    }).catch(() => {});
  };

  const handleOffset = () => {
    if (!requireWholesaleCustomer()) return;
    if (!hasReturns || totals.grand_total >= 0) { notifyWarning('Offset is available only for a negative return total.'); return; }
    handleCompleteSale({ return_mode: 'offset', payment_lines: [], cheque_details: null, notes: 'Return balance offset' }).catch(() => {});
  };

  const handleQuickCod = () => {
    if (totals.grand_total < 0) { notifyWarning('Use Offset for a negative return total, or add replacements.'); return; }
    if (currentTab.items.length === 0) {
      notifyWarning('Add products to the bill first');
      return;
    }
    if (!requireWholesaleCustomer()) return;
    handleCompleteSale({
      payment_lines: [{ method: 'cod', amount: totals.grand_total, currency: 'LKR' }],
      cheque_details: null,
      notes: 'Cash on Delivery (COD) Sale'
    }).catch(() => {});
  };

  // Keyboard shortcuts: F4/F10 for Payment Modal, F12 for Quick Cash, F9 for COD
  useEffect(() => {
    if (!isPageActive) return undefined;
    if (isReturnOpen || isPaymentOpen || isAddCustomerOpen || isCreateReservationOpen || isReservationsModalOpen || isMarginOverrideOpen || completedSaleDoc || completedReservationDoc) return undefined;
    const handleKeyDown = (e) => {
      if (e.key === 'F4' || e.key === 'F10') {
        e.preventDefault();
        handleTriggerCheckout();
      } else if (e.key === 'F12') {
        e.preventDefault();
        handleQuickCash();
      } else if (e.key === 'F9') {
        e.preventDefault();
        handleQuickCod();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  const handleUpdateCurrentTab = (updater) => {
    setTabs(prev => prev.map(t => t.id === activeTabId ? updater(t) : t));
  };

  const handleAddTab = () => {
    const nextId = (tabs[tabs.length - 1]?.id || 0) + 1;
    const newTab = { id: nextId, label: `Bill ${nextId}`, items: [], customer: null, docType: 'sales_invoice', discount: 0, source_reserved_doc_id: null };
    setTabs(prev => [...prev, newTab]);
    setActiveTabId(nextId);
  };

  const handleCloseTab = (id) => {
    if (tabs.length <= 1) {
      setTabs([DEFAULT_BILL]);
      setActiveTabId(1);
      return;
    }
    const remaining = tabs.filter(t => t.id !== id);
    setTabs(remaining);
    if (activeTabId === id) {
      setActiveTabId(remaining[0]?.id || 1);
    }
  };

  const handleAddToCart = (product, qty = 1, isWarranty = false) => {
    const normalPrice = calculateWholesaleItemPrice(product, qty, currentTab.customer, []);
    const unitPrice = isWarranty ? 0 : normalPrice;

    handleUpdateCurrentTab(tab => {
      const existingIdx = tab.items.findIndex(it =>
        it.product.id === product.id &&
        !it.is_return &&
        Boolean(it.is_warranty_replacement) === Boolean(isWarranty)
      );

      if (existingIdx >= 0) {
        const updated = [...tab.items];
        updated[existingIdx].qty += qty;
        return { ...tab, items: updated };
      } else {
        return {
          ...tab,
          items: [...tab.items, {
            product,
            qty,
            unit_price: unitPrice,
            original_unit_price: normalPrice,
            discount_amount: 0,
            unit_cost_snapshot: product.weighted_cost_lkr || 0,
            is_warranty_replacement: isWarranty,
            warranty_note: isWarranty ? 'Warranty Replacement' : ''
          }]
        };
      }
    });
  };

  const handleSplitWarranty = (idx) => {
    handleUpdateCurrentTab(tab => {
      const it = tab.items[idx];
      if (!it || it.qty <= 1) return tab;

      const updated = [...tab.items];
      updated[idx] = { ...it, qty: it.qty - 1 };

      const existingWarrantyIdx = updated.findIndex(x => x.product.id === it.product.id && x.is_warranty_replacement);
      if (existingWarrantyIdx >= 0) {
        updated[existingWarrantyIdx].qty += 1;
      } else {
        updated.splice(idx + 1, 0, {
          product: it.product,
          qty: 1,
          unit_price: 0,
          original_unit_price: it.original_unit_price || it.unit_price,
          discount_amount: 0,
          unit_cost_snapshot: it.unit_cost_snapshot,
          is_warranty_replacement: true,
          warranty_note: 'Warranty Replacement'
        });
      }

      return { ...tab, items: updated };
    });
  };

  // Trigger Reserve Order Popup Modal
  const buildReservationPlan = (source) => {
    const pools = new Map();
    let valid = true;
    const plannedItems = currentTab.items.map(item => {
      const productId = item.product?.id || item.product_id || item.id;
      if (!pools.has(productId)) {
        const stock = stockBalances[productId] || {};
        const isTransitGroup = isTransitGroupLine(item);
        pools.set(productId, {
          onHand: isTransitGroup ? 0 : Math.max(0, Number(stock.qty_available) || 0),
          incoming: isTransitGroup
            ? Math.max(0, Number(item.product?.incoming_available ?? item.product?.qty_in_transit) || 0)
            : Math.max(0, (Number(stock.qty_in_transit) || 0) - (Number(stock.qty_in_transit_reserved) || 0))
        });
      }
      const pool = pools.get(productId);
      const qty = Math.max(0, Number(item.qty) || 0);
      let reservedInTransit = 0;
      let reservedOnHand = qty;
      if (source === 'incoming') {
        reservedInTransit = Math.min(qty, pool.incoming);
        reservedOnHand = qty - reservedInTransit;
      }
      if (reservedOnHand > pool.onHand || reservedInTransit > pool.incoming) valid = false;
      pool.onHand = Math.max(0, pool.onHand - reservedOnHand);
      pool.incoming = Math.max(0, pool.incoming - reservedInTransit);
      return {
        ...item,
        transit_group_id: getTransitGroupLineId(item),
        reserved_on_hand_qty: reservedOnHand,
        reserved_in_transit_qty: reservedInTransit
      };
    });
    return { valid, items: plannedItems };
  };

  const handleReserveBill = () => {
    if (hasReturns) { notifyWarning('Return items must be exchanged now, not reserved.'); return; }
    if (currentTab.items.length === 0) {
      notifyWarning('Cannot reserve an empty bill. Add products first.');
      return;
    }

    if (!requireWholesaleCustomer()) return;

    const onHandPlan = buildReservationPlan('on_hand');
    const incomingPlan = buildReservationPlan('incoming');
    if (!onHandPlan.valid && !incomingPlan.valid) {
      notifyWarning('Cannot reserve: quantity exceeds unreserved on-hand plus unreserved in-transit stock.');
      return;
    }

    setReservationForm({
      reservation_source: onHandPlan.valid ? 'on_hand' : 'incoming',
      customer_name: currentTab.customer?.business_name || '',
      customer_phone: currentTab.customer?.phone || '',
      advance_amount: '',
      payment_method: 'cash',
      cheque_no: '',
      cheque_date: new Date().toISOString().slice(0, 10),
      cheque_bank: '',
      cheque_branch: '',
      notes: ''
    });

    setIsCreateReservationOpen(true);
  };

  // Confirm and Save Reservation with Optional Advance
  const handleConfirmReservation = async (e) => {
    e.preventDefault();
    if (hasReturns) { notifyWarning('A bill containing returns cannot be reserved.'); return; }
    if (!requireWholesaleCustomer()) return;
    const advAmt = Number(reservationForm.advance_amount) || 0;

    if (advAmt < 0) {
      notifyWarning('Advance amount cannot be negative.');
      return;
    }

    if (advAmt > totals.grand_total) {
      notifyWarning(`Advance payment cannot exceed the total bill amount (Rs. ${totals.grand_total.toLocaleString()}).`);
      return;
    }

    if (advAmt > 0 && reservationForm.payment_method === 'cheque' && (!reservationForm.cheque_no || !reservationForm.cheque_date || !reservationForm.cheque_bank)) {
      notifyWarning('Enter the cheque number, cheque date and bank.');
      return;
    }

    try {
      const reservationPlan = buildReservationPlan(reservationForm.reservation_source);
      if (!reservationPlan.valid) {
        notifyWarning('Stock availability changed. Review the reservation source and quantities again.');
        return;
      }
      const docPayload = {
        doc_type: 'reserved_order',
        reservation_source: reservationForm.reservation_source,
        customer_id: currentTab.customer?.id || null,
        customer_name: reservationForm.customer_name || currentTab.customer?.business_name || 'Customer Hold / Reserved',
        customer_phone: reservationForm.customer_phone || currentTab.customer?.phone || null,
        customer: currentTab.customer || null,
        items: reservationPlan.items,
        discount_amount: effectiveCartDiscount,
        advance_amount: advAmt,
        payment_lines: advAmt > 0 ? [{
          method: reservationForm.payment_method,
          amount: advAmt,
          currency: 'LKR',
          bank_account_id: null,
          cheque_details: reservationForm.payment_method === 'cheque' ? {
            cheque_no: reservationForm.cheque_no,
            cheque_date: reservationForm.cheque_date,
            bank_name: reservationForm.cheque_bank,
            branch: reservationForm.cheque_branch || null
          } : null,
          reference: `Advance deposit for Reservation`
        }] : [],
        cheque_details: (reservationForm.payment_method === 'cheque' && advAmt > 0) ? {
          cheque_no: reservationForm.cheque_no,
          cheque_date: reservationForm.cheque_date,
          bank_name: reservationForm.cheque_bank,
          branch: reservationForm.cheque_branch || null
        } : null,
        notes: reservationForm.notes || `Stock hold reserved for ${reservationForm.customer_name || currentTab.customer?.business_name || 'Customer'}`
      };

      const postedReservation = await postSalesDocument(docPayload);
      setCompletedReservationDoc(postedReservation);

      // Clear bill
      handleUpdateCurrentTab(tab => ({
        ...tab,
        items: [],
        customer: null,
        discount: 0,
        discount_value: 0,
        discount_type: 'amount',
        source_reserved_doc_id: null
      }));

      setIsCreateReservationOpen(false);
    } catch (err) {
      notifyError('Failed to reserve stock: ' + err.message);
    }
  };

  // Load an existing reservation into POS to complete sale
  const handleLoadReservationIntoPOS = (resDoc) => {
    const incomingOutstanding = getIncomingReservationQty(resDoc);
    if (incomingOutstanding > 0) {
      notifyWarning(`${resDoc.doc_no} is still waiting for ${incomingOutstanding} incoming unit${incomingOutstanding === 1 ? '' : 's'}.`);
      return;
    }
    const cust = customers.find(c => c.id === resDoc.customer_id) || {
      id: resDoc.customer_id,
      business_name: resDoc.customer_name,
      phone: resDoc.customer_phone
    };

    handleUpdateCurrentTab(tab => ({
      ...tab,
      label: `From ${resDoc.doc_no}`,
      customer: cust,
      items: resDoc.items || [],
      discount: resDoc.discount_amount || 0,
      discount_value: resDoc.discount_amount || 0,
      discount_type: 'amount',
      source_reserved_doc_id: resDoc.id
    }));

    setIsReservationsModalOpen(false);
    notifySuccess(`Reservation ${resDoc.doc_no} loaded into POS! Click Checkout [F4] to collect payment and generate invoice.`);
  };

  const handleTriggerCheckout = () => {
    if (currentTab.items.length === 0) {
      notifyWarning('Cannot checkout an empty bill');
      return;
    }
    if (!requireWholesaleCustomer()) return;
    if (totals.grand_total < 0) { notifyWarning('Use Offset to reduce the customer balance, or add replacements. Cash refunds are not available.'); return; }
    if (!currentTab.source_reserved_doc_id && currentTab.items.some(item => item.product?.pos_transit_only || item.product?.is_transit_group)) {
      notifyWarning('Items selected from the In Transit tab cannot be invoiced yet. Use Reserve Stock, then convert the reservation after arrival.');
      return;
    }

    // Check minimum profit margin protection (5.0%)
    const lowMarginItems = [];
    const minMarginPct = companySettings?.min_profit_pct || 5.0;

    currentTab.items.forEach(it => {
      if (it.is_warranty_replacement || it.is_return) return; // Returns keep their original prices.
      const cost = it.unit_cost_snapshot || it.product.weighted_cost_lkr || 0;
      if (cost > 0 && it.unit_price > 0) {
        const marginPct = ((it.unit_price - cost) / it.unit_price) * 100;
        if (marginPct < minMarginPct) {
          lowMarginItems.push({
            ...it,
            marginPct: marginPct.toFixed(1),
            minAllowedPrice: (cost / (1 - (minMarginPct / 100))).toFixed(2)
          });
        }
      }
    });

    if (lowMarginItems.length > 0) {
      setPendingLowMarginItems(lowMarginItems);
      setIsMarginOverrideOpen(true);
      return;
    }

    setIsPaymentOpen(true);
  };

  const handleCompleteSale = async (paymentData) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    try {
      if (totals.grand_total < 0 && paymentData.return_mode !== 'offset') throw new Error('Use Offset for a negative return total, or add replacements.');
      if (paymentData.return_mode === 'offset' && totals.grand_total >= 0) throw new Error('Offset requires a negative total.');
      if (hasReturns && currentTab.source_reserved_doc_id) throw new Error('Complete reservations separately from exchanges.');
      if (!currentTab.customer?.id) {
        throw new Error('Select a wholesale customer before completing this sale.');
      }
      if (!currentTab.source_reserved_doc_id && currentTab.items.some(item => item.product?.pos_transit_only || item.product?.is_transit_group)) {
        throw new Error('In-transit items must be reserved and received before invoicing.');
      }
      const docPayload = {
        doc_type: 'sales_invoice',
        exchange_id: currentTab.exchange_id,
        return_mode: paymentData.return_mode,
        source_reserved_doc_id: currentTab.source_reserved_doc_id || null,
        customer_id: currentTab.customer.id,
        customer_name: currentTab.customer.business_name,
        customer_phone: currentTab.customer?.phone || null,
        items: currentTab.items,
        discount_amount: effectiveCartDiscount,
        payment_lines: paymentData.payment_lines,
        cheque_details: paymentData.cheque_details,
        notes: paymentData.notes
      };

      const postedDoc = await postSalesDocument(docPayload);

      // Look up live customer from context to get exact current balance
      const liveCust = currentTab.customer
        ? (customers.find(c => String(c.id) === String(currentTab.customer.id)) || currentTab.customer)
        : null;

      const outstanding = postedDoc.customer_receivable !== undefined
        ? Number(postedDoc.customer_receivable)
        : ((Number(liveCust?.current_receivable) || 0) + Number(postedDoc.balance_due || 0));

      const updatedCust = liveCust ? {
        ...liveCust,
        current_receivable: outstanding,
        unallocated_credit: postedDoc.customer_credit ?? liveCust.unallocated_credit
      } : null;

      // Notify success with exact customer outstanding balance if credit was used
      if (postedDoc.return_offset_amount > 0) {
        notifySuccess(`Offset saved. Customer balance: ${formatCurrency(outstanding)}${postedDoc.customer_credit > 0 ? ` · Credit: ${formatCurrency(postedDoc.customer_credit)}` : ''}`);
      } else if (postedDoc.balance_due > 0 && liveCust) {
        notifySuccess(`Invoice ${postedDoc.doc_no} posted! ${liveCust.business_name} Outstanding Balance: ${formatCurrency(outstanding)}`);
      } else {
        notifySuccess(`Invoice ${postedDoc.doc_no} posted successfully!`);
      }

      // Open Sale Completed Modal displaying the invoice and outstanding balance with download/print options
      setCompletedSaleDoc({
        ...exchangeDisplayDocument(postedDoc),
        customer: updatedCust,
        customer_receivable: outstanding
      });

      // Reset the current bill tab cleanly
      handleUpdateCurrentTab(tab => ({
        ...tab,
        items: [],
        customer: null,
        discount: 0,
        discount_value: 0,
        discount_type: 'amount',
        source_reserved_doc_id: null,
        exchange_id: null
      }));

      setIsPaymentOpen(false);
    } catch (err) {
      notifyError('Failed to post sales invoice: ' + err.message);
      throw err;
    } finally {
      submittingRef.current = false;
    }
  };

  const handleCreateCustomerSubmit = async (e) => {
    e.preventDefault();
    if (savingCustomerRef.current) return;
    savingCustomerRef.current = true;
    setIsSavingCustomer(true);
    try {
      const created = await saveCustomer(newCustomerForm);
      if (created) handleUpdateCurrentTab(t => ({ ...t, customer: created }));
      setIsAddCustomerOpen(false);
      setNewCustomerForm({ business_name: '', contact_person: '', phone: '', price_tier: 'Dealer', credit_limit: 500000, credit_days: 30 });
    } catch (error) {
      notifyError('Failed to save customer: ' + error.message);
    } finally {
      savingCustomerRef.current = false;
      setIsSavingCustomer(false);
    }
  };

  return (
    <div className="pos-workspace">
      {/* Top Multi-Bill Tabs & Reservation Bar */}
      <div className="bill-tabs-bar" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div className="bill-tabs-scroll" style={{ display: 'flex', gap: 4, alignItems: 'center', overflowX: 'auto' }}>
          {tabs.map(t => (
            <div
              key={t.id}
              onClick={() => setActiveTabId(t.id)}
              className={`bill-tab ${t.id === activeTabId ? 'active' : ''}`}
            >
              <span>{t.label} ({t.items.length})</span>
              {tabs.length > 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleCloseTab(t.id);
                  }}
                  className="bill-tab-close"
                >
                  &times;
                </button>
              )}
            </div>
          ))}
          <button onClick={handleAddTab} className="bill-tab add-btn">
            + New Bill
          </button>
        </div>

        {/* Quick Open Reservations Drawer Trigger */}
        <button
          type="button"
          onClick={() => setIsReservationsModalOpen(true)}
          className="reserved-bills-button"
          style={{
            background: openReservations.length > 0 ? '#ffca58' : '#2a2a2a',
            color: openReservations.length > 0 ? '#000' : '#fff',
            border: 'none',
            borderRadius: 6,
            padding: '4px 12px',
            fontSize: 12,
            fontWeight: 700,
            cursor: 'pointer',
            display: 'flex',
            alignItems: 'center',
            gap: 6
          }}
        >
          <span>📌 Reserved Bills</span>
          <span
            style={{
              background: openReservations.length > 0 ? '#000' : '#444',
              color: '#fff',
              borderRadius: '50%',
              padding: '1px 6px',
              fontSize: 11
            }}
          >
            {openReservations.length}
          </span>
        </button>
      </div>

      {/* POS Top Customer Header */}
      <CustomerHeader
        selectedCustomer={currentTab.customer}
        onSelectCustomer={(cust) => handleUpdateCurrentTab(t => ({ ...t, customer: cust,
          items: t.customer?.id !== cust?.id ? t.items.filter(item => !item.is_return) : t.items,
          exchange_id: t.customer?.id !== cust?.id ? null : t.exchange_id }))}
        onOpenAddCustomer={() => setIsAddCustomerOpen(true)}
        docType={currentTab.docType}
        onChangeDocType={(dt) => handleUpdateCurrentTab(t => ({ ...t, docType: dt }))}
      />
      <div className="pos-return-toolbar"><button type="button" className="secondary-button" disabled={!currentTab.customer?.id || !!currentTab.source_reserved_doc_id}
        onClick={() => setIsReturnOpen(true)} title="Select this customer's original invoice items">↩ Return items</button>
        {hasReturns && <span>Return credit {formatCurrency(totals.return_total)} · {totals.grand_total < 0 ? 'Use Offset to deduct from the customer balance, or add replacements' : 'Only the difference is payable'}</span>}
      </div>
      {isReturnOpen && currentTab.customer && <ReturnPicker key={currentTab.customer.id} customer={currentTab.customer} cartItems={currentTab.items}
        onClose={() => setIsReturnOpen(false)} onAdd={(item, qty, damaged) => handleUpdateCurrentTab(tab => {
          if (tab.customer?.id !== item.customer_id) return tab;
          const used = tab.items.filter(line => line.is_return && line.original_item_id === item.id).reduce((sum, line) => sum + Math.abs(Number(line.qty)), 0);
          if (used + qty > Number(item.remaining_qty)) return tab;
          return { ...tab, exchange_id: tab.exchange_id || crypto.randomUUID(), items: [...tab.items, makeReturnCartLine(item, qty, damaged)] };
        })} />}

      {/* Main Split Body: Left Bill Items (Cart) | Right Products Catalog & Search */}
      <div className="pos-main-split">
        {/* Left: Bill / Cart & Settlement */}
        <div className="pos-left-pane">
          {currentTab.source_reserved_doc_id && (
            <div
              className="pos-conversion-banner"
              style={{
                background: 'rgba(255, 202, 88, 0.12)',
                border: '1px solid #ffca58',
                padding: '6px 12px',
                fontSize: 12,
                color: '#ffca58',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center'
              }}
            >
              <span>⚡ Converting Reserved Stock to Sale</span>
              <span className="mono font-semibold">Ref: {currentTab.label}</span>
            </div>
          )}

          <PosCart
            items={currentTab.items}
            customer={currentTab.customer}
            discount={effectiveCartDiscount}
            discountType={currentTab.discount_type || 'amount'}
            discountValue={currentTab.discount_value !== undefined ? currentTab.discount_value : currentTab.discount}
            totals={totals}
            onUpdateQty={(idx, newQty) => handleUpdateCurrentTab(tab => {
              const updated = [...tab.items];
              if (updated[idx].is_return) {
                const item = updated[idx];
                const other = updated.filter((line, index) => index !== idx && line.is_return && line.original_item_id === item.original_item_id).reduce((sum, line) => sum + Math.abs(Number(line.qty)), 0);
                updated[idx] = { ...item, qty: -Math.min(Math.max(0.01, Math.abs(Number(newQty))), item.return_max_qty - other) };
                return { ...tab, items: updated };
              }
              if (newQty <= 0) {
                updated.splice(idx, 1);
              } else {
                updated[idx].qty = newQty;
              }
              return { ...tab, items: updated };
            })}
            onUpdateUnitPrice={(idx, newPrice) => handleUpdateCurrentTab(tab => {
              const updated = [...tab.items];
              if (updated[idx].is_return) return tab;
              updated[idx].unit_price = Number(newPrice) || 0;
              return { ...tab, items: updated };
            })}
            onUpdateItemDiscount={(idx, discAmount) => handleUpdateCurrentTab(tab => {
              const updated = [...tab.items];
              if (updated[idx].is_return) return tab;
              updated[idx].discount_amount = Math.max(0, Number(discAmount) || 0);
              return { ...tab, items: updated };
            })}
            onToggleWarranty={(idx) => handleUpdateCurrentTab(tab => {
              const updated = [...tab.items];
              const it = updated[idx];
              if (it.is_return) return tab;
              const isW = !it.is_warranty_replacement;
              const normalPrice = calculateWholesaleItemPrice(it.product, it.qty, tab.customer, []);
              updated[idx] = {
                ...it,
                is_warranty_replacement: isW,
                unit_price: isW ? 0 : (it.original_unit_price || normalPrice),
                original_unit_price: it.original_unit_price || it.unit_price || normalPrice,
                warranty_note: isW ? (it.warranty_note || 'Warranty Replacement') : ''
              };
              return { ...tab, items: updated };
            })}
            onSplitWarranty={handleSplitWarranty}
            onUpdateWarrantyNote={(idx, note) => handleUpdateCurrentTab(tab => {
              const updated = [...tab.items];
              updated[idx].warranty_note = note;
              return { ...tab, items: updated };
            })}
            onRemoveItem={(idx) => handleUpdateCurrentTab(tab => {
              const updated = [...tab.items];
              updated.splice(idx, 1);
              return { ...tab, items: updated };
            })}
            onReturnDamaged={(idx, damaged) => handleUpdateCurrentTab(tab => ({ ...tab, items: tab.items.map((item, index) => index === idx && item.is_return ? { ...item, return_damaged: damaged } : item) }))}
            onChangeCartDiscount={(type, value) => handleUpdateCurrentTab(tab => {
              const numVal = Math.max(0, Number(value) || 0);
              return {
                ...tab,
                discount_type: type,
                discount_value: numVal,
                discount: type === 'percent'
                  ? Number(((outgoingSubtotal(tab.items) * numVal) / 100).toFixed(2))
                  : numVal
              };
            })}
            onClearCart={() => handleUpdateCurrentTab(tab => ({ ...tab, items: [], discount: 0, discount_value: 0, discount_type: 'amount', source_reserved_doc_id: null }))}
            onReserve={handleReserveBill}
            onCheckout={handleTriggerCheckout}
            onQuickCash={handleQuickCash}
            onQuickCredit={handleQuickCredit}
            onOffset={handleOffset}
            onQuickCod={handleQuickCod}
          />
        </div>

        {/* Right: Product Search & Categories Explorer Grid */}
        <div className="pos-right-pane">
          <ProductSearchGrid
            customer={currentTab.customer}
            onAddToCart={handleAddToCart}
          />
        </div>
      </div>

      {/* Payment & Multi-Tender Modal */}
      {isPaymentOpen && (
        <PaymentModal
          totals={totals}
          customer={currentTab.customer}
          onClose={() => setIsPaymentOpen(false)}
          onConfirmPayment={handleCompleteSale}
        />
      )}

      {/* Minimum Margin Override Protection Modal */}
      {isMarginOverrideOpen && (
        <MarginOverrideModal
          lowMarginItems={pendingLowMarginItems}
          minProfitPct={companySettings?.min_profit_pct || 5.0}
          onClose={() => setIsMarginOverrideOpen(false)}
          onProceedAnyway={() => {
            setIsMarginOverrideOpen(false);
            setIsPaymentOpen(true);
          }}
        />
      )}

      {/* Open Customer Reservations Modal */}
      {isReservationsModalOpen && (
        <div className="modal-overlay">
          <div className="modal-box modal-lg" style={{ maxWidth: 850 }}>
            <div className="modal-header">
              <h3>📌 Active Customer Stock Reservations ({openReservations.length})</h3>
              <button onClick={() => setIsReservationsModalOpen(false)} className="modal-close">&times;</button>
            </div>
            <div className="modal-body" style={{ maxHeight: 520, overflowY: 'auto' }}>
              {openReservations.length === 0 ? (
                <div style={{ textAlign: 'center', padding: 40, color: 'var(--muted)' }}>
                  <div style={{ fontSize: 32, marginBottom: 8 }}>📌</div>
                  <div style={{ fontSize: 16, fontWeight: 600 }}>No Active Reservations</div>
                  <div style={{ fontSize: 13, marginTop: 4 }}>
                    To hold stock for a customer, add products in POS and click "📌 Reserve Stock".
                  </div>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {openReservations.map(res => (
                    <div
                      key={res.id}
                      style={{
                        background: '#1e1e1e',
                        border: '1px solid #ffca58',
                        borderRadius: 8,
                        padding: 14
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                        <div>
                          <span className="mono font-semibold" style={{ color: '#ffca58', fontSize: 14 }}>
                            {res.doc_no}
                          </span>
                          <span style={{ marginLeft: 12, fontWeight: 700, fontSize: 14 }}>
                            {res.customer_name}
                          </span>
                          {res.customer_phone && (
                            <span style={{ marginLeft: 8, color: 'var(--muted)', fontSize: 12 }}>
                              ({res.customer_phone})
                            </span>
                          )}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                            Date: {formatDate(res.doc_date)}
                          </span>
                          <span className={`badge ${getIncomingReservationQty(res) > 0 ? 'badge-primary' : 'badge-success'}`} style={{ fontSize: 11 }}>
                            {getIncomingReservationQty(res) > 0 ? `WAITING: ${getIncomingReservationQty(res)} INCOMING` : 'READY / HELD ON-HAND'}
                          </span>
                        </div>
                      </div>

                      {/* Item Breakdown */}
                      <div style={{ background: '#141414', padding: '8px 12px', borderRadius: 4, marginBottom: 10, fontSize: 12 }}>
                        {(res.items || []).map((it, i) => (
                          <div key={i} style={{ display: 'flex', justifyContent: 'space-between', padding: '2px 0' }}>
                            <span>
                              {it.qty}x {it.product?.name || 'Product'} {it.is_warranty_replacement ? '[WARRANTY]' : ''}
                            </span>
                            <span className="mono">
                              {it.is_warranty_replacement ? 'Rs. 0.00' : formatCurrency(it.qty * (Number(it.unit_price) || 0))}
                            </span>
                          </div>
                        ))}
                      </div>

                      {/* Actions */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div>
                          <span style={{ fontSize: 11, color: 'var(--muted)' }}>Total Value: </span>
                          <span className="mono font-semibold" style={{ fontSize: 15, color: 'var(--text)' }}>
                            {formatCurrency(res.grand_total)}
                          </span>
                        </div>

                        <div style={{ display: 'flex', gap: 8 }}>
                          <button
                            type="button"
                            onClick={async () => {
                              if (window.confirm(`Release reserved stock for ${res.doc_no}?`)) {
                                try {
                                  await cancelReservation(res.id);
                                } catch (error) {
                                  notifyError(error.message || 'Reservation could not be released.');
                                }
                              }
                            }}
                            className="secondary-button small-button"
                            style={{ color: '#ff8e8e', borderColor: '#ff8e8e' }}
                          >
                            ❌ Release Stock
                          </button>

                          <button
                            type="button"
                            onClick={() => handleLoadReservationIntoPOS(res)}
                            disabled={getIncomingReservationQty(res) > 0}
                            className="primary-button small-button"
                            style={{ fontWeight: 700 }}
                            title={getIncomingReservationQty(res) > 0 ? 'Wait until all reserved incoming stock arrives' : 'Load and invoice this reservation'}
                          >
                            ⚡ Convert to Sale & Invoice
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Create New Reservation with Advance Payment Modal */}
      {isCreateReservationOpen && (
        <div className="modal-overlay" style={{ zIndex: 10000 }}>
          <div className="modal-box modal-md" style={{ maxWidth: 540 }}>
            <div className="modal-header" style={{ borderBottomColor: '#ffca58' }}>
              <h3 style={{ color: '#ffca58', display: 'flex', alignItems: 'center', gap: 6 }}>
                <span>📌</span> Reserve Order & Hold Stock
              </h3>
              <button type="button" onClick={() => setIsCreateReservationOpen(false)} className="modal-close">&times;</button>
            </div>
            <form onSubmit={handleConfirmReservation}>
              <div className="modal-body" style={{ gap: 12 }}>
                {/* Order Summary Header */}
                <div className="reservation-order-summary" style={{ background: '#1c1c1c', border: '1px solid var(--line)', borderRadius: 6, padding: '10px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <span style={{ fontSize: 11, color: 'var(--muted)', display: 'block' }}>TOTAL ORDER VALUE</span>
                    <span className="mono font-semibold" style={{ fontSize: 18, color: '#fff' }}>
                      {formatCurrency(totals.grand_total)}
                    </span>
                  </div>
                  <span className="badge badge-warning" style={{ fontSize: 11 }}>
                    {currentTab.items.length} items ({currentTab.items.reduce((s, i) => s + (Number(i.qty) || 0), 0)} units)
                  </span>
                </div>

                <div style={{ background: '#171717', border: '1px solid var(--line)', borderRadius: 6, padding: 12 }}>
                  <label style={{ fontSize: 12, fontWeight: 800, marginBottom: 8, display: 'block' }}>RESERVATION SOURCE</label>
                  <div className="reservation-source-grid">
                    <button
                      type="button"
                      disabled={!buildReservationPlan('on_hand').valid}
                      onClick={() => setReservationForm(prev => ({ ...prev, reservation_source: 'on_hand' }))}
                      className={`secondary-button ${reservationForm.reservation_source === 'on_hand' ? 'active' : ''}`}
                      style={{ padding: 10, textAlign: 'left', borderColor: reservationForm.reservation_source === 'on_hand' ? '#52e37e' : undefined }}
                    >
                      <strong style={{ display: 'block', color: '#52e37e' }}>✓ Use Current Stock</strong>
                      <small style={{ color: 'var(--muted)' }}>Hold sellable stock now; customer does not wait.</small>
                    </button>
                    <button
                      type="button"
                      disabled={!buildReservationPlan('incoming').valid}
                      onClick={() => setReservationForm(prev => ({ ...prev, reservation_source: 'incoming' }))}
                      className={`secondary-button ${reservationForm.reservation_source === 'incoming' ? 'active' : ''}`}
                      style={{ padding: 10, textAlign: 'left', borderColor: reservationForm.reservation_source === 'incoming' ? '#38bdf8' : undefined }}
                    >
                      <strong style={{ display: 'block', color: '#38bdf8' }}>🚢 Wait for Transit</strong>
                      <small style={{ color: 'var(--muted)' }}>Use incoming stock first and keep current stock sellable.</small>
                    </button>
                  </div>

                  <div style={{ marginTop: 9, display: 'grid', gap: 4 }}>
                    {buildReservationPlan(reservationForm.reservation_source).items.map((item, index) => (
                      <div className="reservation-allocation-row" key={`${item.product?.id || item.product_id}-${index}`} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 11.5, color: 'var(--muted)' }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.product?.name || item.product_name}</span>
                        <span className="mono" style={{ flexShrink: 0 }}>
                          Current: {item.reserved_on_hand_qty} · Transit: {item.reserved_in_transit_qty}
                        </span>
                      </div>
                    ))}
                  </div>

                  {reservationForm.reservation_source === 'incoming' && (
                    <small style={{ display: 'block', marginTop: 8, color: '#9bdcff' }}>
                      This order cannot be converted to an invoice until every incoming portion has arrived.
                    </small>
                  )}
                </div>

                {/* Customer Details */}
                <div className="pos-form-two-column" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div>
                    <label style={{ fontSize: 12 }}>Customer / Business Name</label>
                    <input
                      type="text"
                      placeholder="e.g. Apex Tech Solutions"
                      value={reservationForm.customer_name}
                      readOnly
                      style={{ fontSize: 13 }}
                    />
                  </div>
                  <div>
                    <label style={{ fontSize: 12 }}>Phone / WhatsApp</label>
                    <input
                      type="text"
                      placeholder="e.g. 0771234567"
                      value={reservationForm.customer_phone}
                      readOnly
                      style={{ fontSize: 13 }}
                    />
                  </div>
                </div>

                {/* Advance Deposit Section */}
                <div style={{ background: 'rgba(255, 202, 88, 0.06)', border: '1px solid rgba(255, 202, 88, 0.35)', borderRadius: 6, padding: '12px 14px' }}>
                  <div className="reservation-advance-heading" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <strong style={{ fontSize: 13, color: '#ffca58', display: 'flex', alignItems: 'center', gap: 5 }}>
                      <span>💵</span> Advance Payment Deposit
                    </strong>
                    <span style={{ fontSize: 11, color: 'var(--muted)' }}>
                      Optional (Leave 0 if no advance)
                    </span>
                  </div>

                  <div className="pos-form-two-column" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                    <div>
                      <label style={{ fontSize: 11, color: 'var(--muted)' }}>Advance Amount (Rs)</label>
                      <input
                        type="number"
                        min="0"
                        max={totals.grand_total}
                        step="100"
                        placeholder="0"
                        className="mono font-semibold"
                        value={reservationForm.advance_amount}
                        onChange={(e) => setReservationForm(prev => ({ ...prev, advance_amount: e.target.value }))}
                        style={{ color: '#ffca58', fontSize: 14 }}
                      />
                    </div>
                    <div>
                      <label style={{ fontSize: 11, color: 'var(--muted)' }}>Payment Method</label>
                      <select
                        value={reservationForm.payment_method}
                        onChange={(e) => setReservationForm(prev => ({ ...prev, payment_method: e.target.value }))}
                        disabled={!Number(reservationForm.advance_amount)}
                        style={{ fontSize: 13 }}
                      >
                        <option value="cash">💵 Cash</option>
                        <option value="bank">🏦 Bank Transfer</option>
                        <option value="cheque">📝 Cheque</option>
                      </select>
                    </div>
                  </div>

                  {/* Cheque Fields if Cheque Method */}
                  {Number(reservationForm.advance_amount) > 0 && reservationForm.payment_method === 'cheque' && (
                    <div className="pos-form-two-column" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 10, paddingTop: 10, borderTop: '1px dashed rgba(255, 202, 88, 0.2)' }}>
                      <div>
                        <label style={{ fontSize: 11 }}>Cheque Number *</label>
                        <input
                          type="text"
                          required
                          placeholder="e.g. 984712"
                          value={reservationForm.cheque_no}
                          onChange={(e) => setReservationForm(prev => ({ ...prev, cheque_no: e.target.value }))}
                          style={{ fontSize: 12 }}
                        />
                      </div>
                      <div>
                        <label style={{ fontSize: 11 }}>Cheque Date</label>
                        <input
                          type="date"
                          value={reservationForm.cheque_date}
                          onChange={(e) => setReservationForm(prev => ({ ...prev, cheque_date: e.target.value }))}
                          style={{ fontSize: 12 }}
                        />
                      </div>
                      <div>
                        <label style={{ fontSize: 11 }}>Cheque Bank *</label>
                        <input
                          type="text"
                          required
                          value={reservationForm.cheque_bank}
                          onChange={(e) => setReservationForm(prev => ({ ...prev, cheque_bank: e.target.value }))}
                          style={{ fontSize: 12 }}
                        />
                      </div>
                      <div>
                        <label style={{ fontSize: 11 }}>Branch</label>
                        <input
                          type="text"
                          value={reservationForm.cheque_branch}
                          onChange={(e) => setReservationForm(prev => ({ ...prev, cheque_branch: e.target.value }))}
                          style={{ fontSize: 12 }}
                        />
                      </div>
                    </div>
                  )}
                </div>

                {/* Notes */}
                <div>
                  <label style={{ fontSize: 11, color: 'var(--muted)' }}>Reservation Notes / Remarks</label>
                  <input
                    type="text"
                    placeholder="e.g. Waiting for transit container arrival / Pickup on Saturday"
                    value={reservationForm.notes}
                    onChange={(e) => setReservationForm(prev => ({ ...prev, notes: e.target.value }))}
                    style={{ fontSize: 12 }}
                  />
                </div>
              </div>

              <div className="modal-footer reservation-modal-footer" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <button type="button" onClick={() => setIsCreateReservationOpen(false)} className="secondary-button">
                  Cancel
                </button>
                <button
                  type="submit"
                  style={{
                    background: '#ffca58',
                    color: '#000',
                    fontWeight: 800,
                    padding: '8px 20px',
                    borderRadius: 4,
                    border: 'none',
                    cursor: 'pointer',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6
                  }}
                >
                  <span>📌</span> Confirm & Hold Reservation
                  {Number(reservationForm.advance_amount) > 0 && ` (Rs. ${Number(reservationForm.advance_amount).toLocaleString()} Advance)`}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Quick Add Customer Modal */}
      {isAddCustomerOpen && (
        <div className="modal-overlay">
          <div className="modal-box modal-md">
            <div className="modal-header">
              <h3>Quick Add Wholesale Customer</h3>
              <button onClick={() => setIsAddCustomerOpen(false)} className="modal-close">&times;</button>
            </div>
            <form onSubmit={handleCreateCustomerSubmit}>
              <div className="modal-body">
                <div style={{ marginBottom: 12 }}>
                  <label>Business / Shop Name *</label>
                  <input
                    type="text"
                    required
                    value={newCustomerForm.business_name}
                    onChange={(e) => setNewCustomerForm(prev => ({ ...prev, business_name: e.target.value }))}
                  />
                </div>
                <div className="pos-form-two-column" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                  <div>
                    <label>Contact Person</label>
                    <input
                      type="text"
                      value={newCustomerForm.contact_person}
                      onChange={(e) => setNewCustomerForm(prev => ({ ...prev, contact_person: e.target.value }))}
                    />
                  </div>
                  <div>
                    <label>Phone / WhatsApp *</label>
                    <input
                      type="text"
                      required
                      value={newCustomerForm.phone}
                      onChange={(e) => setNewCustomerForm(prev => ({ ...prev, phone: e.target.value }))}
                    />
                  </div>
                </div>
                <div className="pos-form-two-column" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 12 }}>
                  <div>
                    <label>Assigned Price Tier</label>
                    <select
                      value={newCustomerForm.price_tier}
                      onChange={(e) => setNewCustomerForm(prev => ({ ...prev, price_tier: e.target.value }))}
                    >
                      <option value="Standard">Standard Wholesale</option>
                      <option value="Tier1">Tier 1 Volume (3% Off)</option>
                      <option value="VIP">VIP Direct (8% Off)</option>
                      <option value="Dealer">Authorized Dealer Price</option>
                    </select>
                  </div>
                  <div>
                    <label>Credit Limit (Rs)</label>
                    <input
                      type="number"
                      className="mono"
                      value={newCustomerForm.credit_limit}
                      onChange={(e) => setNewCustomerForm(prev => ({ ...prev, credit_limit: Number(e.target.value) || 0 }))}
                    />
                  </div>
                </div>
              </div>
              <div className="modal-footer">
                <button type="button" onClick={() => setIsAddCustomerOpen(false)} className="secondary-button">
                  Cancel
                </button>
                <button type="submit" disabled={isSavingCustomer} className="primary-button">
                  {isSavingCustomer ? 'Saving…' : 'Create Customer'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Reservation confirmation and sharing */}
      {completedReservationDoc && (
        <div className="modal-overlay">
          <div className="modal-box modal-md" style={{ maxWidth: 540 }}>
            <div className="modal-header" style={{ background: '#102331', borderBottom: '1px solid #38bdf8' }}>
              <h3 style={{ color: '#7dd3fc', display: 'flex', alignItems: 'center', gap: 8, margin: 0 }}>
                <span>📌</span> Reservation Created
              </h3>
              <button type="button" onClick={() => setCompletedReservationDoc(null)} className="modal-close">&times;</button>
            </div>

            <div className="modal-body" style={{ padding: 20 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', marginBottom: 14 }}>
                <div>
                  <span style={{ fontSize: 11, color: 'var(--muted)', textTransform: 'uppercase' }}>Reservation Number</span>
                  <div className="mono font-semibold" style={{ fontSize: 18, color: 'var(--primary)' }}>{completedReservationDoc.doc_no}</div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <span style={{ fontSize: 11, color: 'var(--muted)', textTransform: 'uppercase' }}>Date</span>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>{formatDate(completedReservationDoc.doc_date || completedReservationDoc.created_at)}</div>
                </div>
              </div>

              <div style={{ background: '#1e1e1e', padding: 12, borderRadius: 6, border: '1px solid var(--line)', marginBottom: 14 }}>
                <span style={{ fontSize: 11, color: 'var(--muted)', textTransform: 'uppercase' }}>Reserved For</span>
                <div style={{ fontSize: 15, fontWeight: 700, marginTop: 2 }}>{completedReservationDoc.customer_name || 'Customer'}</div>
              </div>

              <div className="reservation-confirmation-summary">
                <div><small>RESERVED TOTAL</small><strong>{formatCurrency(completedReservationDoc.grand_total)}</strong></div>
                <div><small>ADVANCE PAID</small><strong>{formatCurrency(completedReservationDoc.paid_amount)}</strong></div>
                <div><small>BALANCE ON SALE</small><strong>{formatCurrency(completedReservationDoc.balance_due)}</strong></div>
              </div>

              <div style={{ background: '#102331', border: '1px solid #38bdf8', color: '#bae6fd', borderRadius: 8, padding: 12, marginBottom: 16 }}>
                <strong style={{ display: 'block', marginBottom: 3 }}>
                  {getIncomingReservationQty(completedReservationDoc) > 0
                    ? `Waiting for ${getIncomingReservationQty(completedReservationDoc)} incoming unit${getIncomingReservationQty(completedReservationDoc) === 1 ? '' : 's'}`
                    : 'Stock is reserved and ready'}
                </strong>
                <small>This is a reservation confirmation, not a sales invoice. The final invoice is issued when the sale is completed.</small>
              </div>

              <div className="reservation-confirmation-actions">
                <button type="button" onClick={() => generateInvoicePDF(completedReservationDoc, companySettings, completedReservationDoc.customer, 'A4', products)} className="secondary-button">
                  <span>⤓</span> Reservation PDF
                </button>
                <button type="button" onClick={() => printInvoiceDocument(completedReservationDoc, companySettings, completedReservationDoc.customer, 'A4', products)} className="secondary-button bright">
                  <span>🖨</span> Print
                </button>
                {(completedReservationDoc.customer?.whatsapp || completedReservationDoc.customer?.phone || completedReservationDoc.customer_phone) && (
                  <button type="button" onClick={handleShareCompletedReservation} disabled={isSharingReservation} className="secondary-button reservation-whatsapp-button">
                    <span>💬</span>
                    <span>{isSharingReservation ? 'Preparing…' : 'WhatsApp'}<small>Send reservation</small></span>
                  </button>
                )}
                <button type="button" onClick={() => setCompletedReservationDoc(null)} className="primary-button">Done</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Sale Completed & Customer Outstanding Balance Summary Modal */}
      {completedSaleDoc && (
        <div className="modal-overlay">
          <div className="modal-box modal-md" style={{ maxWidth: 540 }}>
            <div className="modal-header" style={{ background: '#12251a', borderBottom: '1px solid #10b981' }}>
              <h3 style={{ color: '#52e37e', display: 'flex', alignItems: 'center', gap: 8, margin: 0 }}>
                <span>✅</span> {completedSaleDoc.return_offset_amount > 0 ? 'Offset Saved' : 'Sale Completed & Invoice Posted'}
              </h3>
              <button
                type="button"
                onClick={() => setCompletedSaleDoc(null)}
                className="modal-close"
              >
                &times;
              </button>
            </div>

            <div className="modal-body" style={{ padding: 20 }}>
              {/* Document Banner */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
                <div>
                  <span style={{ fontSize: 11, color: 'var(--muted)', textTransform: 'uppercase' }}>Invoice Number</span>
                  <div className="mono font-semibold" style={{ fontSize: 18, color: 'var(--primary)' }}>
                    {completedSaleDoc.doc_no}
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <span style={{ fontSize: 11, color: 'var(--muted)', textTransform: 'uppercase' }}>Date</span>
                  <div style={{ fontSize: 13, fontWeight: 600 }}>
                    {formatDate(completedSaleDoc.doc_date || completedSaleDoc.created_at)}
                  </div>
                </div>
              </div>

              {/* Customer Box */}
              <div style={{ background: '#1e1e1e', padding: 12, borderRadius: 6, border: '1px solid var(--line)', marginBottom: 14 }}>
                <span style={{ fontSize: 11, color: 'var(--muted)', textTransform: 'uppercase' }}>Customer</span>
                <div style={{ fontSize: 15, fontWeight: 700, marginTop: 2 }}>
                  {completedSaleDoc.customer_name || 'Wholesale customer'}
                </div>
              </div>

              {/* Financial Breakdown Grid */}
              <div className="pos-completed-financial-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 14 }}>
                <div style={{ background: '#222', padding: 12, borderRadius: 6, border: '1px solid var(--line)' }}>
                  <span style={{ fontSize: 11, color: 'var(--muted)' }}>BILL TOTAL</span>
                  <div className="mono font-semibold" style={{ fontSize: 18, color: '#fff', marginTop: 2 }}>
                    {formatCurrency(completedSaleDoc.grand_total)}
                  </div>
                </div>
                <div style={{ background: '#222', padding: 12, borderRadius: 6, border: '1px solid var(--line)' }}>
                  <span style={{ fontSize: 11, color: 'var(--muted)' }}>PAID NOW</span>
                  <div className="mono font-semibold" style={{ fontSize: 18, color: '#52e37e', marginTop: 2 }}>
                    {formatCurrency(completedSaleDoc.paid_amount)}
                  </div>
                </div>
              </div>

              {completedSaleDoc.return_offset_amount > 0 && <div className="pos-return-toolbar">
                <span>Balance reduced: {formatCurrency(Number(completedSaleDoc.return_offset_amount) - Number(completedSaleDoc.return_credit_added || 0))} · Customer credit: {formatCurrency(completedSaleDoc.customer_credit || 0)} · No cash payment</span>
              </div>}

              {/* Outstanding Balance Highlight Box */}
              <div style={{
                background: completedSaleDoc.balance_due > 0 ? '#261414' : '#142618',
                border: `1.5px solid ${completedSaleDoc.balance_due > 0 ? '#ff8e8e' : '#52e37e'}`,
                borderRadius: 8,
                padding: '14px 16px',
                marginBottom: 16
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div>
                    <span style={{ fontSize: 11.5, color: completedSaleDoc.balance_due > 0 ? '#ff8e8e' : '#52e37e', textTransform: 'uppercase', fontWeight: 800 }}>
                      {completedSaleDoc.balance_due > 0 ? '⚠️ THIS INVOICE BALANCE DUE (CREDIT)' : '✓ INVOICE STATUS'}
                    </span>
                    <div className="mono" style={{ fontSize: 20, fontWeight: 800, color: completedSaleDoc.balance_due > 0 ? '#ff8e8e' : '#52e37e', marginTop: 2 }}>
                      {completedSaleDoc.balance_due > 0 ? formatCurrency(completedSaleDoc.balance_due) : 'FULLY PAID'}
                    </div>
                  </div>

                  {completedSaleDoc.customer && (
                    <div style={{ textAlign: 'right', borderLeft: '1px solid rgba(255,255,255,0.1)', paddingLeft: 16 }}>
                      <span style={{ fontSize: 11, color: '#93c5fd', textTransform: 'uppercase', fontWeight: 700 }}>
                        TOTAL OUTSTANDING
                      </span>
                      <div className="mono font-semibold" style={{ fontSize: 22, color: Number(completedSaleDoc.customer_receivable || 0) > 0 ? '#ff8e8e' : '#52e37e', marginTop: 2 }}>
                        {formatCurrency(completedSaleDoc.customer_receivable || 0)}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Action Buttons */}
              <div style={{ display: 'flex', gap: 10, justifyContent: 'space-between', flexWrap: 'wrap' }}>
                <button
                  type="button"
                  onClick={() => generateInvoicePDF(completedSaleDoc, companySettings, completedSaleDoc.customer, 'A4', products)}
                  className="secondary-button"
                  style={{ flex: 1, minWidth: 130, padding: '10px 14px', fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                >
                  <span>⤓</span> Download PDF
                </button>

                <button
                  type="button"
                  onClick={() => printInvoiceDocument(completedSaleDoc, companySettings, completedSaleDoc.customer, 'A4', products)}
                  className="secondary-button bright"
                  style={{ flex: 1, minWidth: 130, padding: '10px 14px', fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, borderColor: 'var(--primary)' }}
                >
                  <span>🖨</span> Print Invoice
                </button>

                {(completedSaleDoc.customer?.whatsapp || completedSaleDoc.customer?.phone || completedSaleDoc.customer_phone) && (
                  <button
                    type="button"
                    onClick={handleShareCompletedInvoice}
                    disabled={isSharingInvoice}
                    className="secondary-button"
                    style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}
                  >
                    <span>💬</span> {isSharingInvoice ? 'Preparing…' : 'Share Invoice'}
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => setCompletedSaleDoc(null)}
                  className="primary-button"
                  style={{ flex: 1, minWidth: 140, padding: '10px 14px', fontWeight: 800 }}
                >
                  + Start Next Bill
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
