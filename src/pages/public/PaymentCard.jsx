import { useEffect, useState } from 'react'
import { useParams, useSearchParams } from 'react-router-dom'
import { Check, Copy, CreditCard, Sparkles } from 'lucide-react'
import { fetchPublicPaymentCard, formatPayment } from '../../services/depositService'
import { requireSupabase } from '../../lib/supabaseClient'
import studioFlowLogo from '../../assets/studioflowlogo2.png'
import '../../styles/appointment-deposits.css'

export default function PaymentCard() {
  const { token } = useParams()
  const [searchParams] = useSearchParams()
  const [card, setCard] = useState(null)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState('')
  const [copyError, setCopyError] = useState('')
  const quick = searchParams.get('tipo') === 'rapido'
  const stage = searchParams.get('etapa') === 'balance' ? 'balance' : 'deposit'
  useEffect(() => {
    const tag = document.querySelector('meta[name="robots"]') || document.createElement('meta')
    const previous = tag.getAttribute('content')
    tag.setAttribute('name', 'robots')
    tag.setAttribute('content', 'noindex, nofollow')
    if (!tag.parentNode) document.head.appendChild(tag)
    return () => { if (previous === null) tag.remove(); else tag.setAttribute('content', previous) }
  }, [])
  useEffect(() => {
    let active = true
    setCard(null); setError(''); setCopied(''); setCopyError('')
    const load = async () => {
      if (!quick) return fetchPublicPaymentCard(token)
      const { data, error: rpcError } = await requireSupabase().rpc('studio_flow_get_quick_payment_card', { p_token: token })
      if (rpcError) throw rpcError
      return data
    }
    load().then((data) => {
      if (active) { if (data) setCard(data); else setError(quick ? 'Esta solicitud venció o ya no está disponible. Pide un enlace nuevo a tu artista.' : 'Esta tarjeta no está disponible.') }
    }).catch(() => { if (active) setError('No pudimos abrir esta tarjeta.') })
    return () => { active = false }
  }, [token, quick])
  const copy = async (value = card.clabe, field = 'clabe') => {
    try { await navigator.clipboard.writeText(String(value)); setCopied(field); setCopyError('') }
    catch { setCopyError('No se pudo copiar. Mantén presionado el número para seleccionarlo.') }
  }
  const amount = stage === 'balance' ? card?.balance : card?.deposit
  const received = stage === 'balance' ? card?.balanceReceivedAt : card?.depositReceivedAt
  return <main className="payment-card-page"><header className="payment-card-header"><img src={studioFlowLogo} alt="Studio Flow" /></header>
    <article className="payment-card-shell"><div className="payment-card-eyebrow"><Sparkles size={18} /> {quick ? 'SOLICITUD DE PAGO' : 'TU CITA, A TU RITMO'}</div>
      {error ? <p role="alert">{error}</p> : !card ? <p>Preparando tu tarjeta de pago...</p> : <>
        {quick ? <>
          <h1>{card.kind === 'Pago total' ? 'Pago solicitado' : 'Tu anticipo'}</h1>
          <p>Transfiere directamente a <strong>{card.businessName}</strong>.</p>
          <div className="payment-card-amount">{formatPayment(card.amount)}<small>MXN · {card.kind}</small></div>
          {card.concept && <p>{card.concept}</p>}
          <dl className="payment-card-bank"><div><dt>Banco</dt><dd>{card.bankName}</dd></div><div><dt>Titular</dt><dd>{card.accountHolder}</dd></div><div><dt>CLABE interbancaria</dt><dd className="payment-card-clabe" style={{ userSelect: 'all' }}>{card.clabe}</dd></div></dl>
          <button type="button" className="payment-card-copy" onClick={() => copy(card.clabe, 'clabe')}>{copied === 'clabe' ? <Check size={20} /> : <Copy size={20} />}{copied === 'clabe' ? 'CLABE copiada' : 'Copiar CLABE'}</button>
          <button type="button" className="payment-card-copy" style={{ marginTop: 10, background: '#fff4f2', color: '#55323f', border: '1px solid #d9b9be' }} onClick={() => copy(Number(card.amount).toFixed(2), 'amount')}>{copied === 'amount' ? <Check size={20} /> : <Copy size={20} />}{copied === 'amount' ? 'Importe copiado' : 'Copiar importe'}</button>
          <p className="payment-card-disclaimer">Envía tu comprobante a tu artista después de transferir. Studio Flow no recibe ni confirma el pago.</p>
          <small>Enlace válido hasta {new Date(card.expiresAt).toLocaleDateString('es-MX')}.</small>
        </> : <><h1>{stage === 'deposit' ? 'Tu anticipo' : 'Saldo de tu cita'}</h1><p>Transfiere directamente a <strong>{card.businessName}</strong>.</p>
        {card.cancelled ? <div className="payment-card-state">Esta cita fue cancelada. No realices ningún pago.</div>
          : received ? <div className="payment-card-state"><Check size={20} /> Este pago ya fue confirmado por el negocio.</div>
            : stage === 'balance' && !card.depositReceivedAt ? <div className="payment-card-state">Primero debe confirmarse el anticipo.</div>
              : <><div className="payment-card-amount">{formatPayment(amount)}<small>MXN · {stage === 'deposit' ? 'anticipo' : 'saldo restante'}</small></div>
                <dl className="payment-card-bank"><div><dt>Banco</dt><dd>{card.bankName}</dd></div><div><dt>Titular</dt><dd>{card.accountHolder}</dd></div><div><dt>CLABE</dt><dd className="payment-card-clabe">{card.clabe}</dd></div></dl>
                <button type="button" className="payment-card-copy" onClick={() => copy()}>{copied === 'clabe' ? <Check size={20} /> : <Copy size={20} />}{copied === 'clabe' ? 'CLABE copiada' : 'Copiar CLABE'}</button>
                <div className="payment-card-total"><CreditCard size={18} /><span>Total de la cita: <strong>{formatPayment(card.total)}</strong></span></div>
                {stage === 'deposit' && <p className="payment-card-remaining">Después de este anticipo quedarán {formatPayment(card.balance)} por pagar.</p>}
                <p className="payment-card-disclaimer">Cuando transfieras, avisa al negocio. Solo él puede verificar la recepción en su cuenta y confirmar el pago.</p></>}
        {card.terms && <p className="payment-card-terms">{card.terms}</p>}</>}
        {copyError && <p role="status">{copyError}</p>}
      </>}
    </article><footer>Studio Flow · Los pagos se hacen directamente al negocio.</footer>
  </main>
}
