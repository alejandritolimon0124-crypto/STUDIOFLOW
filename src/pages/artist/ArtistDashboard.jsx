import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import useCurrentTime from '../../hooks/useCurrentTime'
import usePublicBookingShare from '../../hooks/usePublicBookingShare'
import { shareBusinessLocation } from '../../utils/shareBusinessLocation'
import PendingPointsNotice from '../../components/PendingPointsNotice'
import { pendingAppointmentPoints } from '../../utils/pendingAppointmentPoints'
import AgendaCard from '../../components/AgendaCard'
import Button from '../../components/Button'
import Card from '../../components/Card'
import Input from '../../components/Input'
import MetricCard from '../../components/MetricCard'
import { summarizeDay } from '../../utils/daySummary'
import PanelHeader from '../../components/PanelHeader'
import StatusPill from '../../components/StatusPill'
import RescheduleAppointmentButton from '../../components/RescheduleAppointmentButton'
import { useApp } from '../../contexts/appContextCore'
import { paths } from '../../routes/paths'
import { fetchManualArtistAvailability } from '../../services/appointmentService'
import { fetchArtistClients } from '../../services/artistClientService'
import { fetchPaymentSettings } from '../../services/depositService'
import { requireSupabase } from '../../lib/supabaseClient'
import { getClientById } from '../../utils/clientHelpers'
import { formatCurrency } from '../../utils/formatters'
import { calculateFlowPoints, addPointsToClient, vipTierThresholds } from '../../modules/loyalty/flowPointsEngine'
import { calculateAppointmentEconomy } from '../../modules/business/appointmentEconomyEngine'
import { canUseOperationalFeature } from '../../modules/governance/studioGovernance'
import {
  deriveMembershipsFromLegacyData,
  getCurrentArtist,
  getMembershipForArtist,
  getStudioForArtist,
} from '../../modules/entities/entitySelectors'

const artistMetricsPrivacyKey = 'studio-flow-artist-hide-metrics'

function parseDateValue(dateValue) {
  const [year, month, day] = String(dateValue || '').split('-').map(Number)
  if (!year || !month || !day) return new Date()

  return new Date(year, month - 1, day)
}

function getTodayDateValue() {
  const today = new Date()
  today.setMinutes(today.getMinutes() - today.getTimezoneOffset())
  return today.toISOString().slice(0, 10)
}

function getSafeDateValue(dateValue) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(dateValue || '')) ? dateValue : getTodayDateValue()
}

function getSafeDayLabel(dateValue) {
  try {
    const date = parseDateValue(dateValue)
    return date.toLocaleDateString('es-MX', { weekday: 'short', month: 'short', day: 'numeric' })
  } catch {
    return ''
  }
}

function formatDateValue(date) {
  const normalizedDate = new Date(date)
  normalizedDate.setMinutes(normalizedDate.getMinutes() - normalizedDate.getTimezoneOffset())
  return normalizedDate.toISOString().slice(0, 10)
}

function buildVisibleDays(selectedDate) {
  const startDate = parseDateValue(selectedDate)

  return Array.from({ length: 31 }, (_, index) => {
    const date = new Date(startDate)
    date.setDate(startDate.getDate() + index - 15)
    return formatDateValue(date)
  })
}

function getStoredMetricsPrivacy() {
  try {
    return localStorage.getItem(artistMetricsPrivacyKey) === 'true'
  } catch {
    return false
  }
}

function formatProfessionalLocation(location = {}, fallbackCity = '') {
  return [
    location.address,
    location.city || fallbackCity,
    location.state,
    location.postalCode,
  ].filter(Boolean).join(' / ')
}

function hasProfessionalLocationContent(location = {}) {
  return Boolean([
    location.address,
    location.city,
    location.state,
    location.postalCode,
    location.latitude,
    location.longitude,
  ].some((value) => String(value || '').trim()))
}

function getInitials(name = '') {
  return String(name || '')
    .split(' ')
    .filter(Boolean)
    .map((item) => item[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()
}

function getStudioScopedArtistPhoto(profile = {}, studioId = '') {
  const studioPhotoUrls = profile.studioPhotoUrls || {}
  const studioPhoto = studioId ? studioPhotoUrls[studioId] : ''

  return String(studioPhoto || '').trim()
}

function appointmentMatchesWorkContext(appointment = {}, workContext = {}) {
  if (workContext?.contextType === 'membership') {
    return appointment.membershipId === workContext.membershipId
      || appointment.membership_id === workContext.membershipId
  }

  return !(appointment.studioId || appointment.studio_id || appointment.membershipId || appointment.membership_id)
}

function ArtistDashboard({ view = 'agenda' }) {
  const now = useCurrentTime()
  const navigate = useNavigate()
  const {
    adminState,
    agendaSettings,
    artistServices,
    artistState,
    artistAppointments: realArtistAppointments,
    appointmentState,
    session,
    addArtistClient,
    updateArtistClient,
    createManualArtistAppointment,
    loadArtistAppointments,
    manualArtistAppointmentError,
    manualArtistAppointmentStatus,
    isManualArtistAppointmentSaving,
    requestArtistAppointmentConfirmations,
    selectedDate,
    setSelectedDate,
    artistWorkContext,
    artistWorkContextId,
  } = useApp()
  const [showAppointmentForm, setShowAppointmentForm] = useState(false)
  const appointmentFormRef = useRef(null)
  const dayStripRef = useRef(null)
  const [pointsFeedback, setPointsFeedback] = useState(null)
  const [showDatePicker, setShowDatePicker] = useState(false)
  const [appointmentClientQuery, setAppointmentClientQuery] = useState('')
  const [appointmentDraft, setAppointmentDraft] = useState({
    clientId: artistState.clients[0]?.id || '',
    client: artistState.clients[0]?.name || '',
    phone: artistState.clients[0]?.phone || '',
    serviceOfferingId: artistServices.find(s => s.status === 'Activo')?.id || '',
    date: getSafeDateValue(selectedDate),
    time: '10:00',
    notes: '',
  })
  const [clientSearch, setClientSearch] = useState('')
  const [remoteClientResults, setRemoteClientResults] = useState([])
  const [isClientSearchLoading, setIsClientSearchLoading] = useState(false)
  const [clientSearchError, setClientSearchError] = useState('')
  const [availabilitySlots, setAvailabilitySlots] = useState([])
  const [availabilityMeta, setAvailabilityMeta] = useState({ durationMinutes: 0 })
  const [isAvailabilityLoading, setIsAvailabilityLoading] = useState(false)
  const [availabilityError, setAvailabilityError] = useState('')
  const [isCreatingNewClient, setIsCreatingNewClient] = useState(false)
  const [newClient, setNewClient] = useState({ name: '', phone: '', email: '', notes: '' })
  const [hideMetrics, setHideMetrics] = useState(getStoredMetricsPrivacy)
  const [locationShareFeedback, setLocationShareFeedback] = useState('')
  const safeSelectedDate = getSafeDateValue(selectedDate)
  const [previousSelectedDate, setPreviousSelectedDate] = useState(safeSelectedDate)

  if (!appointmentDraft.serviceOfferingId) {
      const firstActiveService = artistServices.find((service) => service.status === 'Activo')
      if (firstActiveService?.id) {
        setAppointmentDraft((currentDraft) => ({ ...currentDraft, serviceOfferingId: firstActiveService.id }))
      }
  }

  if (previousSelectedDate !== safeSelectedDate) {
    setPreviousSelectedDate(safeSelectedDate)
    setAppointmentDraft((currentDraft) => ({
      ...currentDraft,
      date: safeSelectedDate,
      time: currentDraft.date === safeSelectedDate ? currentDraft.time : '',
    }))
  }

  const availabilityKey = JSON.stringify([appointmentDraft.date, appointmentDraft.serviceOfferingId, artistWorkContext, showAppointmentForm])
  const [previousAvailabilityKey, setPreviousAvailabilityKey] = useState('')
  if (previousAvailabilityKey !== availabilityKey) {
    setPreviousAvailabilityKey(availabilityKey)
    setAvailabilitySlots([])
    setAvailabilityMeta({ durationMinutes: 0 })
    setAvailabilityError('')
    setIsAvailabilityLoading(Boolean(showAppointmentForm && appointmentDraft.serviceOfferingId && appointmentDraft.date))
  }
  useEffect(() => {
    if (!showAppointmentForm || !appointmentDraft.serviceOfferingId || !appointmentDraft.date) {
      return undefined
    }

    let isActive = true

    fetchManualArtistAvailability({
      serviceOfferingId: appointmentDraft.serviceOfferingId,
      date: appointmentDraft.date,
      workContext: artistWorkContext,
    })
      .then((availability) => {
        if (!isActive) return
        setAvailabilitySlots(availability.slots)
        setAvailabilityMeta({ durationMinutes: availability.durationMinutes })
        setAppointmentDraft((currentDraft) => (
          availability.slots.some((slot) => slot.time === currentDraft.time)
            ? currentDraft
            : { ...currentDraft, time: '' }
        ))
      })
      .catch((error) => {
        if (!isActive) return
        setAvailabilitySlots([])
        setAvailabilityMeta({ durationMinutes: 0 })
        setAvailabilityError(error.message || 'No se pudieron cargar horarios disponibles.')
      })
      .finally(() => {
        if (isActive) setIsAvailabilityLoading(false)
      })

    return () => {
      isActive = false
    }
  }, [appointmentDraft.date, appointmentDraft.serviceOfferingId, artistWorkContext, showAppointmentForm])

  const clientSearchKey = JSON.stringify([clientSearch, artistWorkContext])
  const [previousClientSearchKey, setPreviousClientSearchKey] = useState(clientSearchKey)
  if (previousClientSearchKey !== clientSearchKey) {
    setPreviousClientSearchKey(clientSearchKey)
    setRemoteClientResults([])
    setIsClientSearchLoading(clientSearch.trim().length >= 2)
    setClientSearchError('')
  }
  useEffect(() => {
    const search = clientSearch.trim()

    if (search.length < 2) {
      return undefined
    }

    let isActive = true

    fetchArtistClients({ search, limit: 5, workContext: artistWorkContext })
      .then((clients) => {
        if (!isActive) return
        setRemoteClientResults(clients)
      })
      .catch((error) => {
        if (!isActive) return
        setRemoteClientResults([])
        setClientSearchError(error.message || 'No se pudieron buscar clientas registradas.')
      })
      .finally(() => {
        if (isActive) setIsClientSearchLoading(false)
      })

    return () => {
      isActive = false
    }
  }, [artistWorkContext, clientSearch])

  useEffect(() => {
    if (!showAppointmentForm) return

    window.requestAnimationFrame(() => {
      appointmentFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    })
  }, [showAppointmentForm])

  useEffect(() => {
    try {
      const activeDay = dayStripRef.current?.querySelector('.active')
      activeDay?.scrollIntoView({ block: 'nearest', inline: 'center' })
    } catch {
      // La tira sigue funcionando aunque el navegador no soporte scrollIntoView con opciones.
    }
  }, [safeSelectedDate])
  const localProfiles = session.user ? [{ ...session.user, id: session.user.id }] : []
  const artistStudioMemberships = deriveMembershipsFromLegacyData({ artists: adminState.artists })
  const selectorArtists = adminState.artists.map((artist) => (
    getMembershipForArtist({
      artistId: artist.id,
      studioId: session.user?.studioId,
      artistStudioMemberships,
    })
      ? { ...artist, profileId: session.user?.id }
      : artist
  ))
  const sessionArtist = session.artist
    ? {
        ...session.artist,
        name: session.artist.display_name || session.artist.displayName || session.profile?.display_name,
        owner: session.artist.display_name || session.artist.displayName || session.profile?.display_name,
        profileId: session.profile?.id || session.user?.profileId,
      }
    : null
  const primaryArtist = sessionArtist || getCurrentArtist({ session, profiles: localProfiles, artists: selectorArtists }) || selectorArtists[0]
  const primaryMembership = getMembershipForArtist({
    artistId: primaryArtist?.id,
    artistStudioMemberships,
  })
  const activeWorkContextStudioId = artistWorkContext?.contextType === 'membership'
    ? artistWorkContext.studioId
    : null
  const currentStudio = activeWorkContextStudioId
    ? adminState.studios.find((studio) => studio.id === activeWorkContextStudioId)
    : getStudioForArtist({
    artistId: primaryArtist?.id,
    studios: adminState.studios,
    artistStudioMemberships,
    preferredStudioId: primaryMembership?.studioId,
  }) || adminState.studios[0]
  const authenticatedArtistProfile = artistState.profile || {}
  const artistPersonalInfo = authenticatedArtistProfile.personalInfo || {}
  const authenticatedArtistName = session.artist?.display_name
    || session.artist?.displayName
    || session.profile?.display_name
    || session.profile?.displayName
    || ''
  const profileName = artistPersonalInfo.artisticName || authenticatedArtistName
  const studioProfile = currentStudio?.profile || {}
  const activeContextIsMembership = artistWorkContext?.contextType === 'membership'
    || String(artistWorkContextId || '').startsWith('membership:')
  const canAccessArtistMarketplace = !activeContextIsMembership
  const artistDisplayName = activeContextIsMembership
    ? artistWorkContext?.studioName || studioProfile.commercialName || currentStudio?.name || 'Estudio'
    : profileName || 'Artista profesional'
  const publicBookingShare = usePublicBookingShare({
    artistId: activeContextIsMembership ? null : primaryArtist?.id,
    studioId: activeContextIsMembership ? activeWorkContextStudioId : null,
    businessName: artistDisplayName,
  })
  const heroPhotoLabel = activeContextIsMembership
    ? profileName || authenticatedArtistName || artistDisplayName
    : artistDisplayName
  const studioScopedArtistPhoto = activeContextIsMembership
    ? getStudioScopedArtistPhoto(authenticatedArtistProfile, activeWorkContextStudioId)
    : ''
  const profilePhoto = activeContextIsMembership
    ? studioScopedArtistPhoto
    : authenticatedArtistProfile.photoUrl || ''
  const customProfileLocation = authenticatedArtistProfile.professionalLocation?.customLocation || {}
  const heroLocation = hasProfessionalLocationContent(customProfileLocation)
    ? formatProfessionalLocation(customProfileLocation)
    : ''
  const shareLocation = () => {
    const location = activeContextIsMembership
      ? currentStudio?.professionalLocation || currentStudio?.profile?.professionalLocation
      : customProfileLocation
    const shared = shareBusinessLocation({
      businessName: artistDisplayName,
      location,
      fallbackAddress: activeContextIsMembership ? currentStudio?.profile?.addressLine || currentStudio?.addressLine : '',
      studio: activeContextIsMembership,
    })
    if (!shared) setLocationShareFeedback('Agrega la ubicación de tu negocio en tu perfil para poder compartirla.')
    else setLocationShareFeedback('')
  }
  const studioNameLabel = ''
  const canUseEconomy = canUseOperationalFeature(currentStudio, 'economy')
  const artistOperationalStatus = String(session.artist?.status || primaryArtist?.status || 'Activo').toLowerCase()
  const canManageOwnAppointments = ![
    'pending',
    'pendiente',
    'rejected',
    'rechazado',
    'suspended',
    'suspendido',
    'inactive',
    'inactivo',
  ].includes(artistOperationalStatus)

  // Lógica de agenda dinámica
  const realArtistAppointmentSourceReady = !session.isMockSession && appointmentState.artistLoaded
  const artistAppointmentSource = realArtistAppointmentSourceReady
    ? realArtistAppointments
    : artistState.appointments
  const activeContextAppointments = artistAppointmentSource.filter((appointment) => (
    appointmentMatchesWorkContext(appointment, artistWorkContext)
  ))
  const appointmentsAwaitingPoints = realArtistAppointmentSourceReady
    ? pendingAppointmentPoints(activeContextAppointments, now)
    : []
  const attendedClientIds = new Set(activeContextAppointments
    .filter((appointment) => (
      appointment.clientId
      && !['Cancelada', 'No show'].includes(appointment.status)
      && !['cancelled', 'no_show'].includes(String(appointment.appointmentStatus || '').toLowerCase())
      && (
        appointment.status === 'Completada'
        || String(appointment.appointmentStatus || '').toLowerCase() === 'completed'
        || (appointment.startsAt && new Date(appointment.startsAt).getTime() < now)
      )
    ))
    .map((appointment) => appointment.clientId))
  const normalizedAppointmentClientQuery = appointmentClientQuery.trim().toLowerCase()
  const appointmentsMatchingClientQuery = normalizedAppointmentClientQuery
    ? activeContextAppointments.filter((appointment) => {
      if (appointment.clientId && !attendedClientIds.has(appointment.clientId)) return false

      const searchableText = [
        appointment.client,
        appointment.clientName,
        appointment.clientPhone,
        appointment.phone,
        appointment.clientEmail,
        appointment.email,
      ].filter(Boolean).join(' ').toLowerCase()

      return searchableText.includes(normalizedAppointmentClientQuery)
    })
    : activeContextAppointments
  const appointmentsForSelectedDate = appointmentsMatchingClientQuery
    .filter(apt => apt?.date === safeSelectedDate && apt?.type === 'appointment')
    .sort((firstAppointment, secondAppointment) => (
      String(firstAppointment.time || '').localeCompare(String(secondAppointment.time || ''))
      || String(firstAppointment.id || '').localeCompare(String(secondAppointment.id || ''))
    ))
  const hasAppointments = appointmentsForSelectedDate.length > 0
  
  const summary = summarizeDay(activeContextAppointments.filter((item) => item.date === safeSelectedDate && item.type === 'appointment'), agendaSettings, safeSelectedDate)
  const occupancy = summary.occupancy
  const occupancyLabel = occupancy == null ? 'Sin jornada' : `${occupancy}%`

  // Determinar el día de la semana
  const dayOfWeek = getSafeDayLabel(safeSelectedDate)
  const visibleDays = useMemo(() => buildVisibleDays(safeSelectedDate), [safeSelectedDate])
  const selectAgendaDate = (dateValue) => {
    const nextDate = getSafeDateValue(dateValue)
    setSelectedDate(nextDate)
    setShowDatePicker(false)
  }

  const filteredClients = [
    ...remoteClientResults,
    ...artistState.clients,
  ].filter((client, index, clients) => (
    `${client.name} ${client.email || ''} ${client.phone || ''}`.toLowerCase().includes(clientSearch.toLowerCase())
    && clients.findIndex((item) => item.id === client.id) === index
  )).slice(0, 5)
  const hasMatches = filteredClients.length > 0
  const showCreateOption = clientSearch.trim() && !hasMatches && !isClientSearchLoading
  const selectedService = artistServices.find((item) => item.id === appointmentDraft.serviceOfferingId)
    || artistServices.find((item) => item.status === 'Activo')

  const saveAppointment = async () => {
    if (!canManageOwnAppointments) return
    if (!selectedService?.id || !appointmentDraft.date || !appointmentDraft.time) return

    let nextClientId = appointmentDraft.clientId

    let createdClient = null

    if (isCreatingNewClient) {
      nextClientId = `artist-client-${Date.now()}`
      createdClient = {
        ...newClient,
        studioId: currentStudio?.id || null,
        id: nextClientId,
        vipTier: 'Glow',
        flowPoints: 0,
        streak: 1,
        totalVisits: 1,
        pointsExpirationDate: '2026-12-31',
        preferredServices: [selectedService.name],
        favoriteArtist: artistDisplayName,
        lastVisit: appointmentDraft.date,
        nextRecommendedVisit: appointmentDraft.date,
        rewardsHistory: [],
      }
      addArtistClient(createdClient)
    }

    const clientName = isCreatingNewClient
      ? newClient.name
      : artistState.clients.find((client) => client.id === nextClientId)?.name || appointmentDraft.client

    const [firstName, ...lastNameParts] = String(isCreatingNewClient ? newClient.name : appointmentDraft.client || clientName || '')
      .trim()
      .split(/\s+/)
    const savedAppointment = await createManualArtistAppointment({
      clientId: nextClientId || null,
      firstName: firstName || 'Clienta',
      lastName: lastNameParts.join(' ') || 'Studio Flow',
      phone: isCreatingNewClient ? newClient.phone : appointmentDraft.phone,
      email: isCreatingNewClient ? newClient.email : '',
      serviceOfferingId: selectedService.id,
      date: appointmentDraft.date,
      time: appointmentDraft.time,
      notes: appointmentDraft.notes,
      workContext: artistWorkContext,
    })

    if (!savedAppointment) return

    // Calculate and add Flow Points
    const pointsEarned = calculateFlowPoints(selectedService.serviceTier)
    const client = artistState.clients.find(c => c.id === nextClientId) || createdClient
    if (client) {
      const updatedClient = addPointsToClient(client, pointsEarned)
      updateArtistClient(client.id, updatedClient)
      const nextTier = vipTierThresholds.find((tier) => tier.minPoints > updatedClient.flowPoints)
      const pointsToNext = nextTier ? nextTier.minPoints - updatedClient.flowPoints : 0
      setPointsFeedback({
        clientName: clientName,
        points: pointsEarned,
        pointsToNext,
      })
      setTimeout(() => setPointsFeedback(null), 3000)
    }

    setShowAppointmentForm(false)
    setClientSearch('')
    setIsCreatingNewClient(false)
    setNewClient({ name: '', phone: '', email: '', notes: '' })
    await loadArtistAppointments()
  }

  const toggleMetricsPrivacy = () => {
    setHideMetrics((currentValue) => {
      const nextValue = !currentValue

      try {
        localStorage.setItem(artistMetricsPrivacyKey, String(nextValue))
      } catch {
        // La preferencia visual sigue activa en la sesion aunque localStorage falle.
      }

      return nextValue
    })
  }

  return (
    <main className={`dashboard-grid artist-grid view-${view}`}>
        {view === 'agenda' && (
          <>
            <PendingPointsNotice appointments={appointmentsAwaitingPoints} audience="business" onOpen={() => {
              if (appointmentsAwaitingPoints[0]?.date) setSelectedDate(appointmentsAwaitingPoints[0].date)
              navigate(`${paths.artistAppointments}?pendientes=1`)
            }} />
            <section className="hero-panel studio-hero artist-profile-hero mobile-screen professional-home-hero artist-home-hero">
              <div className="artist-hero-copy">
                <span className="professional-home-kicker">TU ESPACIO PROFESIONAL</span>
                <h2>{artistDisplayName}</h2>
                {studioNameLabel && <small>{studioNameLabel}</small>}
                {!activeContextIsMembership && canManageOwnAppointments && <QuickDepositRequest key={session.artist?.id} artistId={session.artist?.id} businessName={artistDisplayName} />}
                <span className="professional-home-location">{heroLocation || 'Ubicación profesional por confirmar'}</span>
              </div>
              <div className="artist-hero-photo">
                {profilePhoto ? (
                  <img src={profilePhoto} alt={`Foto de ${heroPhotoLabel}`} />
                ) : (
                  <span>{getInitials(heroPhotoLabel)}</span>
                )}
              </div>
              <div className="hero-actions artist-hero-actions">
                <Button
                  disabled={!canManageOwnAppointments}
                  onClick={() => {
                    setAppointmentDraft((currentDraft) => ({ ...currentDraft, date: safeSelectedDate }))
                    setShowAppointmentForm(true)
                  }}
                >
                  Agregar cita
                </Button>
                <Button disabled={publicBookingShare.loading || !publicBookingShare.available} onClick={publicBookingShare.share}>Compartir enlace para agendar</Button>
                <Button className="full-width" variant="ghost" onClick={() => navigate(`${paths.artistAccounting}?tarjeta=1`, { state: { returnTo: paths.artistAgenda } })}>Volante digital</Button>
                <Button className="full-width" variant="ghost" onClick={shareLocation}>Compartir ubicación</Button>
              </div>
              {publicBookingShare.feedback && <small className="studio-owner-share-feedback">{publicBookingShare.feedback}</small>}
              {locationShareFeedback && <small className="studio-owner-share-feedback">{locationShareFeedback}</small>}
              {!hideMetrics && (
                <div className="hero-summary">
                  <span>{primaryArtist?.plan || 'Perfil profesional'}</span>
                  <strong>{occupancyLabel}</strong>
                  <small>ocupacion del {safeSelectedDate}</small>
                </div>
              )}
            </section>

            {pointsFeedback && (
              <div className="points-feedback">
                <strong>✨ +{pointsFeedback.points} Flow Points</strong>
                <p>{pointsFeedback.pointsToNext > 0 ? `Estás a ${pointsFeedback.pointsToNext} puntos de tu próxima recompensa.` : 'Ya estás listo para tu próxima recompensa.'}</p>
              </div>
            )}

            <div className="professional-metrics-toggle">
              <Button variant="ghost" size="sm" onClick={toggleMetricsPrivacy}>
                {hideMetrics ? 'Mostrar métricas' : 'Ocultar métricas'}
              </Button>
            </div>

            {!hideMetrics && (
              <>
                <MetricCard label="Citas pendientes" value={summary.pending} trend={`${summary.completed} completadas · ${summary.cancelled} canceladas`} className="mobile-compact professional-home-metric" />
                <MetricCard label="Ocupación" value={occupancyLabel} trend={safeSelectedDate} tone={occupancy > 80 ? 'sage' : 'rose'} className="mobile-compact professional-home-metric" />
                <MetricCard label="Ingresos completados" value={summary.income == null ? 'Por confirmar' : formatCurrency(summary.income)} trend={safeSelectedDate} tone="nude" className="mobile-compact professional-home-metric" />
              </>
            )}

            {showAppointmentForm && (
              <div ref={appointmentFormRef}>
                <Card className="mobile-screen primary-panel professional-appointment-form">
                <PanelHeader
                  title="Nueva cita"
                  eyebrow="Agenda"
                  action={<Button variant="ghost" size="sm" onClick={() => setShowAppointmentForm(false)}>Ocultar</Button>}
                />
                <div className="form-stack compact-form">
                  <label className="input-field">
                    <span>Cliente</span>
                    {!isCreatingNewClient ? (
                      <>
                        <input
                          type="text"
                          placeholder="Buscar clienta..."
                          value={clientSearch}
                          onChange={(event) => {
                            setClientSearch(event.target.value)
                            setAppointmentDraft((currentDraft) => ({
                              ...currentDraft,
                              clientId: '',
                              client: event.target.value,
                            }))
                          }}
                          onFocus={() => setClientSearch(appointmentDraft.client)}
                        />
                        {clientSearch && (
                          <div className="autocomplete-suggestions">
                            {filteredClients.map((client) => (
                              <button
                                key={client.id}
                                type="button"
                                className="suggestion-item"
                                onClick={() => {
                                  setAppointmentDraft({ ...appointmentDraft, clientId: client.id, client: client.name, phone: client.phone })
                                  setClientSearch('')
                                }}
                              >
                                {client.name}
                              </button>
                            ))}
                            {!isClientSearchLoading && !clientSearchError && clientSearch.trim().length >= 2 && !hasMatches && (
                              <div className="suggestion-item muted-suggestion">Sin coincidencias registradas.</div>
                            )}
                            {clientSearchError && (
                              <div className="suggestion-item muted-suggestion">{clientSearchError}</div>
                            )}
                            {showCreateOption && (
                              <button
                                type="button"
                                className="suggestion-item create-new"
                                onClick={() => {
                                  setIsCreatingNewClient(true)
                                  setAppointmentDraft((prev) => ({
                                    ...prev,
                                    clientId: '',
                                    client: clientSearch,
                                    phone: '',
                                  }))
                                  setNewClient({ name: clientSearch, phone: '', email: '', notes: '' })
                                }}
                              >
                                + Crear nueva clienta
                              </button>
                            )}
                          </div>
                        )}
                        {appointmentDraft.clientId && appointmentDraft.client && (
                          <div className="list-row elevated-row" style={{ marginTop: 10 }}>
                            <div>
                              <strong>{appointmentDraft.client}</strong>
                              <small>{appointmentDraft.phone || 'Sin celular registrado'}</small>
                            </div>
                            <StatusPill tone="success">Clienta seleccionada</StatusPill>
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="new-client-form">
                        <input
                          type="text"
                          placeholder="Nombre"
                          value={newClient.name}
                          onChange={(e) => setNewClient({ ...newClient, name: e.target.value })}
                        />
                        <input
                          type="tel"
                          placeholder="Número celular"
                          value={newClient.phone}
                          onChange={(e) => setNewClient({ ...newClient, phone: e.target.value })}
                        />
                        <input
                          type="email"
                          placeholder="Correo para enviar la cita (opcional)"
                          value={newClient.email}
                          onChange={(e) => setNewClient({ ...newClient, email: e.target.value })}
                        />
                        <textarea
                          placeholder="Notas (opcional)"
                          value={newClient.notes}
                          onChange={(e) => setNewClient({ ...newClient, notes: e.target.value })}
                          rows="2"
                        />
                        <div className="form-actions">
                          <Button variant="ghost" size="sm" onClick={() => setIsCreatingNewClient(false)}>Cancelar</Button>
                        </div>
                      </div>
                    )}
                  </label>                  {!isCreatingNewClient && (
                    <Input
                      label="Número celular"
                      type="tel"
                      placeholder="55 0000 0000"
                      value={appointmentDraft.phone}
                      onChange={(event) => setAppointmentDraft({ ...appointmentDraft, phone: event.target.value })}
                    />
                  )}                  <label className="input-field">
                    <span>Servicio</span>
                    <select
                      value={appointmentDraft.serviceOfferingId}
                      onChange={(event) => setAppointmentDraft({ ...appointmentDraft, serviceOfferingId: event.target.value })}
                    >
                      {artistServices.filter(s => s.status === 'Activo').length === 0 && <option value="">Sin servicios activos</option>}
                      {artistServices.filter(s => s.status === 'Activo').map((service) => (
                        <option key={service.id} value={service.id}>
                          {service.name} · {service.duration} · ${Number(service.priceAmount ?? service.price ?? 0).toLocaleString('es-MX')}
                        </option>
                      ))}
                    </select>
                  </label>
                  <Input label="Fecha" type="date" value={appointmentDraft.date} onChange={(event) => setAppointmentDraft({ ...appointmentDraft, date: event.target.value })} />
                  <div className="input-field">
                    <span>Horarios disponibles</span>
                    {isAvailabilityLoading && <small>Cargando horarios...</small>}
                    {!isAvailabilityLoading && availabilityError && (
                      <small style={{ color: 'var(--rose-dark)', fontWeight: 800 }}>{availabilityError}</small>
                    )}
                    {!isAvailabilityLoading && !availabilityError && availabilitySlots.length === 0 && (
                      <small>Sin horarios disponibles</small>
                    )}
                    {!isAvailabilityLoading && availabilitySlots.length > 0 && (
                      <div className="row-actions" style={{ justifyContent: 'flex-start' }}>
                        {availabilitySlots.map((slot) => {
                          const isSelected = appointmentDraft.time === slot.time

                          return (
                            <Button
                              key={slot.id}
                              size="sm"
                              variant={isSelected ? 'primary' : 'ghost'}
                              onClick={() => setAppointmentDraft({ ...appointmentDraft, time: slot.time })}
                              style={isSelected ? {
                                position: 'relative',
                                minWidth: 82,
                                padding: '0 28px 0 18px',
                                background: '#5e3d43',
                                border: '2px solid #5e3d43',
                                borderRadius: 12,
                                boxShadow: '0 12px 24px rgba(94, 61, 67, 0.24)',
                                color: '#fff',
                                fontWeight: 800,
                                transform: 'scale(1.05)',
                              } : undefined}
                            >
                              {slot.time}
                              {isSelected && (
                                <span
                                  aria-hidden="true"
                                  style={{
                                    alignItems: 'center',
                                    background: '#fff',
                                    borderRadius: '999px',
                                    color: '#5e3d43',
                                    display: 'inline-flex',
                                    fontSize: 13,
                                    fontWeight: 900,
                                    height: 22,
                                    justifyContent: 'center',
                                    lineHeight: 1,
                                    position: 'absolute',
                                    right: 5,
                                    top: 4,
                                    width: 22,
                                  }}
                                >
                                  ✓
                                </span>
                              )}
                            </Button>
                          )
                        })}
                      </div>
                    )}
                    {availabilityMeta.durationMinutes > 0 && (
                      <small>Duracion del servicio: {availabilityMeta.durationMinutes} min</small>
                    )}
                  </div>
                  <label className="input-field">
                    <span>Notas</span>
                    <textarea
                      rows="3"
                      value={appointmentDraft.notes}
                      onChange={(event) => setAppointmentDraft({ ...appointmentDraft, notes: event.target.value })}
                    />
                  </label>
                  {isClientSearchLoading && <small>Buscando clientas registradas...</small>}
                  {manualArtistAppointmentError && (
                    <small style={{ color: 'var(--rose-dark)', fontWeight: 800 }}>{manualArtistAppointmentError}</small>
                  )}
                  {manualArtistAppointmentStatus && (
                    <small style={{ color: 'var(--success)', fontWeight: 800 }}>{manualArtistAppointmentStatus}</small>
                  )}
                  <Button
                    className="full-width"
                    disabled={!canManageOwnAppointments || isManualArtistAppointmentSaving}
                    onClick={saveAppointment}
                  >
                    {isManualArtistAppointmentSaving ? 'Guardando cita...' : 'Confirmar cita'}
                  </Button>
                </div>
                </Card>
              </div>
            )}

            <Card className="calendar-card mobile-screen primary-panel professional-day-agenda">
              <PanelHeader 
                title="Agenda visual" 
                eyebrow={dayOfWeek.charAt(0).toUpperCase() + dayOfWeek.slice(1)} 
                action={
                  <div style={{ position: 'relative' }}>
                    <Button variant="ghost" size="sm" onClick={() => setShowDatePicker(!showDatePicker)}>Filtrar</Button>
                    {showDatePicker && (
                      <div style={{ 
                        position: 'absolute', 
                        top: '100%', 
                        right: 0, 
                        zIndex: 20, 
                        background: 'var(--surface)', 
                        border: '1px solid var(--line)', 
                        borderRadius: 'var(--radius)',
                        boxShadow: 'var(--shadow-soft)',
                        padding: '12px',
                        marginTop: '4px',
                        minWidth: '200px'
                      }}>
                        <input 
                          type="date"
                          value={safeSelectedDate}
                          onChange={(e) => selectAgendaDate(e.target.value)}
                          style={{
                            background: '#fff',
                            border: '1px solid var(--line)',
                            borderRadius: 'var(--radius)',
                            padding: '8px 12px',
                            width: '100%',
                            fontSize: '14px',
                            cursor: 'pointer',
                          }}
                        />
                        <input
                          type="search"
                          value={appointmentClientQuery}
                          onChange={(event) => setAppointmentClientQuery(event.target.value)}
                          placeholder="Nombre o celular"
                          style={{
                            background: '#fff',
                            border: '1px solid var(--line)',
                            borderRadius: 'var(--radius)',
                            cursor: 'text',
                            fontSize: '14px',
                            marginTop: '8px',
                            padding: '8px 12px',
                            width: '100%',
                          }}
                        />
                        {normalizedAppointmentClientQuery && (
                          <small style={{ color: 'var(--muted)', display: 'block', fontWeight: 800, marginTop: 8 }}>
                            Solo clientas que ya acudieron a este entorno.
                          </small>
                        )}
                      </div>
                    )}
                  </div>
                } 
              />
              <div className="agenda-rules-strip">
                <span>Intervalo 15 min</span>
                <span>Anticipacion minima 2 h</span>
                <span>Descanso 14:00 - 15:00</span>
              </div>
              <div className="day-strip scrollable-day-strip professional-day-strip" ref={dayStripRef}>
                {visibleDays.map((dateValue) => {
                  const d = parseDateValue(dateValue)
                  const dayLabel = d.toLocaleDateString('es-MX', { weekday: 'short' }).substring(0, 3)
                  const dayNum = d.getDate()
                  return (
                    <button 
                      className={safeSelectedDate === dateValue ? 'active' : ''}
                      type="button" 
                      key={dateValue}
                      onClick={() => selectAgendaDate(dateValue)}
                    >
                      <span>{dayLabel}</span>
                      <strong>{dayNum}</strong>
                    </button>
                  )
                })}
              </div>
              {hasAppointments && (
                <div className="row-actions" style={{ justifyContent: 'flex-start', marginBottom: 14 }}>
                  {appointmentsForSelectedDate.some((appointment) => !appointment.confirmationRequestedAt) ? (
                    <Button size="sm" variant="success" onClick={() => requestArtistAppointmentConfirmations({ date: safeSelectedDate })}>
                      Enviar confirmacion
                    </Button>
                  ) : (
                    <StatusPill tone="success">Confirmacion enviada</StatusPill>
                  )}
                </div>
              )}
              {hasAppointments ? (
                <div className="timeline">
                  {appointmentsForSelectedDate.map((item, index) => {
                    const client = getClientById(artistState.clients, item.clientId)
                    const serviceData = artistServices.find(s => s.name === item.service)
                    const economyData = calculateAppointmentEconomy(item, serviceData)
                    return (
                      <AgendaCard
                        appointment={item}
                        accent={index % 2 === 0 ? 'rose' : 'nude'}
                        className="professional-day-appointment"
                        key={`${item.id}-${item.time}`}
                        time={`${item.time} - ${item.end}`}
                        title={client?.name || item.client}
                        subtitle={`${item.service} / ${item.duration} / ${item.contextName || item.room}`}
                        status={item.status}
                        type={item.type}
                        showEconomy={canUseEconomy}
                        economyData={economyData}
                        action={(
                          <>
                            {item.pointsGranted > 0 && <StatusPill tone="success">+{item.pointsGranted} FP automaticos</StatusPill>}
                            {item.appointmentStatus === 'scheduled' && (
                              <RescheduleAppointmentButton appointment={item} onRescheduled={loadArtistAppointments} />
                            )}
                          </>
                        )}
                      />
                    )
                  })}
                </div>
              ) : (
                <div style={{
                  background: 'linear-gradient(135deg, rgba(245, 221, 223, 0.3), rgba(234, 219, 210, 0.2))',
                  borderRadius: 'var(--radius)',
                  padding: '28px 20px',
                  textAlign: 'center',
                  marginTop: '16px',
                }}>
                  <p style={{
                    fontSize: '16px',
                    fontWeight: '600',
                    color: 'var(--text)',
                    margin: '0 0 8px 0',
                  }}>Tu agenda está libre este día ✨</p>
                  <p style={{
                    fontSize: '13px',
                    color: 'var(--muted)',
                    margin: '0 0 16px 0',
                  }}>No hay citas registradas para esta fecha.</p>

                  {canAccessArtistMarketplace && (
                    <Button
                      className="full-width"
                      onClick={() => navigate(paths.artistMarketing)}
                      style={{ marginTop: '16px' }}
                    >
                      Impulsar este día
                    </Button>
                  )}
                </div>
              )}
            </Card>
          </>
        )}

    </main>
  )
}


function QuickDepositRequest({ artistId, businessName }) {
  const dialog = useRef(null)
  const [open, setOpen] = useState(false)
  const [settings, setSettings] = useState(null)
  const [loading, setLoading] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [link, setLink] = useState(null)
  const [generating, setGenerating] = useState(false)
  const [amount, setAmount] = useState('')
  const [kind, setKind] = useState('Anticipo')
  const [client, setClient] = useState('')
  const [concept, setConcept] = useState('')
  useEffect(() => {
    if (!open || !artistId) return undefined
    let active = true
    fetchPaymentSettings('artist', artistId).then((data) => {
      if (!active) return
      setSettings(data)
      if (data.deposit_kind === 'fixed' && Number(data.deposit_value) > 0) setAmount(String(data.deposit_value))
    }).catch(() => {
      if (active) setFeedback('No se pudieron consultar los datos bancarios. Revisa tu conexión e inténtalo de nuevo.')
    }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [artistId, open])
  const begin = () => {
    setSettings(null); setLink(null); setFeedback(''); setAmount(''); setClient(''); setConcept(''); setKind('Anticipo'); setLoading(true); setOpen(true)
    dialog.current?.showModal()
  }
  const close = () => { setOpen(false); setSettings(null); setFeedback(''); setLoading(false) }
  const clabe = String(settings?.clabe || '').trim()
  const bank = String(settings?.bank_name || '').trim()
  const holder = String(settings?.account_holder || '').trim()
  const validBank = Boolean(bank && holder && /^\d{18}$/.test(clabe))
  const validAmount = /^\d+(\.\d{1,2})?$/.test(amount) && Number(amount) > 0 && Number(amount) <= 9999999
  const ready = validBank && validAmount && !loading
  const total = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(validAmount ? Number(amount) : 0)
  const message = [client.trim() ? 'Hola, ' + client.trim() + '.' : 'Hola.', businessName, kind + ': ' + total + ' MXN', concept.trim() && 'Concepto: ' + concept.trim(), 'Banco: ' + bank, 'Titular: ' + holder, 'CLABE interbancaria: ' + clabe, 'Por favor, comparte tu comprobante cuando realices la transferencia.'].filter(Boolean).join('\n')
  const linkKey = JSON.stringify([artistId, amount, kind, concept.trim(), bank, holder, clabe])
  const validLink = link?.key === linkKey ? link.url : ''
  const linkMessage = [client.trim() ? 'Hola, ' + client.trim() + '.' : 'Hola.', businessName, kind + ': ' + total + ' MXN', 'Abre esta tarjeta para copiar la CLABE y el importe de forma sencilla:', validLink, 'Por favor, comparte tu comprobante después de transferir.'].join('\n')
  const generateLink = async () => {
    if (!ready || generating) return
    setGenerating(true); setFeedback('')
    try {
      const { data, error } = await requireSupabase().rpc('studio_flow_create_quick_payment_card', { p_artist_id: artistId, p_amount: Number(amount), p_kind: kind, p_concept: concept.trim() })
      if (error || !/^[0-9a-f]{64}$/.test(String(data))) throw new Error('No se pudo crear la tarjeta.')
      setLink({ key: linkKey, url: window.location.origin + '/pago/' + data + '?tipo=rapido' })
      setFeedback('Tarjeta digital lista. Comparte el enlace con tu clienta. Vigencia: 7 días.')
    } catch { setFeedback('No pudimos crear el enlace. Revisa tu conexión y tus datos bancarios e inténtalo de nuevo.') }
    finally { setGenerating(false) }
  }
  const copyLink = async () => {
    try { await navigator.clipboard.writeText(validLink); setFeedback('Enlace copiado.') }
    catch { setFeedback('No se pudo copiar el enlace. Usa Compartir enlace por WhatsApp.') }
  }
  const copy = async () => {
    try { await navigator.clipboard.writeText(clabe); setFeedback('CLABE copiada.') } catch { setFeedback('No se pudo copiar. Selecciona la CLABE de la tarjeta para copiarla.') }
  }
  const makeCard = () => {
    const canvas = document.createElement('canvas'); canvas.width = 1080; canvas.height = 1050
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('No se pudo generar la imagen.')
    const grad = ctx.createLinearGradient(0, 0, 1080, 1050); grad.addColorStop(0, '#33252d'); grad.addColorStop(1, '#875361')
    ctx.fillStyle = grad; ctx.fillRect(0, 0, 1080, 1050)
    ctx.strokeStyle = '#d8a99b'; ctx.lineWidth = 2; ctx.strokeRect(30, 30, 1020, 990)
    const line = (value, y, size, color = '#fff7ef', weight = 600) => {
      ctx.fillStyle = color; ctx.font = weight + ' ' + size + 'px system-ui, sans-serif'; ctx.fillText(String(value), 78, y, 924)
    }
    line('STUDIO FLOW', 120, 42, '#edc4b2', 700); line(businessName, 200, 48)
    line(kind === 'Anticipo' ? 'Anticipo de reservación' : 'Pago total', 292, 38, '#edc4b2')
    line(total + ' MXN', 395, 82)
    if (concept.trim()) line(concept.trim(), 478, 36)
    if (client.trim()) line('Para: ' + client.trim(), 535, 32)
    ctx.strokeStyle = '#ab8188'; ctx.beginPath(); ctx.moveTo(78, 580); ctx.lineTo(1002, 580); ctx.stroke()
    line('BANCO', 650, 27, '#edc4b2'); line(bank, 705, 42)
    line('TITULAR', 770, 27, '#edc4b2'); line(holder, 825, 42)
    line('CLABE INTERBANCARIA', 894, 27, '#edc4b2'); line(clabe, 961, 56)
    const url = canvas.toDataURL('image/png')
    const bytes = Uint8Array.from(atob(url.split(',')[1]), (char) => char.charCodeAt(0))
    return new File([bytes], 'studio-flow-solicitud-pago.png', { type: 'image/png' })
  }
  const download = (file) => {
    const url = URL.createObjectURL(file); const link = document.createElement('a'); link.href = url; link.download = file.name; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const shareImage = async () => {
    try {
      const file = makeCard()
      if (navigator.canShare?.({ files: [file] }) && navigator.share) {
        await navigator.share({ files: [file], text: message, title: 'Solicitud de pago Studio Flow' })
      } else { download(file); setFeedback('Tarjeta descargada. Para que tu clienta pueda copiar la CLABE, comparte también el enlace digital.') }
    } catch (error) { if (error.name !== 'AbortError') setFeedback('No se pudo compartir la imagen. Usa el enlace digital o Descargar tarjeta.') }
  }
  const panel = { display: 'grid', gap: 12, textAlign: 'left' }
  const field = { width: '100%', minHeight: 44, padding: '10px 12px', border: '1px solid #dec8cc', borderRadius: 9, background: '#fff', color: '#49313f', font: 'inherit', boxSizing: 'border-box' }
  const label = { display: 'grid', gap: 5, color: '#49313f', fontWeight: 600, fontSize: 14 }
  const action = { minHeight: 44, border: '1px solid #c7aeb3', borderRadius: 9, background: '#fff', color: '#613c4a', font: 'inherit', fontWeight: 700, cursor: 'pointer', padding: 10 }
  return <>
    <Button disabled={!artistId} onClick={begin} style={{ margin: '8px 0', background: '#e9b7c0', color: '#35232c', border: '1px solid #edc4c7', minHeight: 40, borderRadius: 8, fontWeight: 800 }}>Solicitar anticipo</Button>
    <dialog ref={dialog} onClose={close} aria-label="Solicitar anticipo" style={{ width: 'min(460px, calc(100vw - 24px))', maxHeight: '85dvh', margin: 'auto', padding: 18, border: '1px solid #dcc0b5', borderRadius: 16, background: '#fff9f6', color: '#49313f', boxSizing: 'border-box', overflow: 'auto', boxShadow: '0 20px 70px #27171b88' }}>
      <div style={panel}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}><h2 style={{ margin: 0, fontSize: 22, color: '#49313f' }}>Solicitar pago</h2><button type="button" onClick={() => dialog.current?.close()} style={action}>Cerrar</button></div>
        {loading && <p role="status">Cargando tus datos bancarios…</p>}
        {!loading && !validBank && <p>Guarda un banco, titular y CLABE de 18 dígitos en Mi perfil para generar la tarjeta.</p>}
        <label style={label}>Tipo de solicitud<select value={kind} onChange={(e) => setKind(e.target.value)} style={field}><option>Anticipo</option><option>Pago total</option></select></label>
        <label style={label}>Importe (MXN)<input type="number" min="0.01" max="9999999" step="0.01" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="300.00" style={field}/></label>
        <label style={label}>Clienta (opcional)<input maxLength={90} value={client} onChange={(e) => setClient(e.target.value)} style={field}/></label>
        <label style={label}>Concepto (opcional)<input maxLength={120} value={concept} onChange={(e) => setConcept(e.target.value)} style={field}/></label>
        <div style={{ display: 'grid', gap: 10, padding: 20, borderRadius: 16, border: '1px solid #d8a99b', background: 'linear-gradient(140deg,#33252d,#875361)', color: '#fff7ef', overflowWrap: 'anywhere' }}>
          <span style={{ color: '#edc4b2', fontWeight: 700, letterSpacing: 2 }}>STUDIO FLOW</span><strong>{businessName}</strong>
          <div style={{ textAlign: 'center', padding: '10px 0 16px', borderBottom: '1px solid #ab8188' }}><small style={{ color: '#edc4b2' }}>{kind === 'Anticipo' ? 'Anticipo de reservación' : 'Pago total'}</small><div style={{ fontSize: 35, fontWeight: 800 }}>{total} <small style={{ fontSize: 13 }}>MXN</small></div>{concept && <div>{concept}</div>}{client && <small>Para: {client}</small>}</div>
          <small style={{ color: '#edc4b2' }}>Banco</small><strong>{bank || 'Sin registrar'}</strong><small style={{ color: '#edc4b2' }}>Titular</small><strong>{holder || 'Sin registrar'}</strong><small style={{ color: '#edc4b2' }}>CLABE interbancaria</small><strong style={{ fontSize: 21, fontVariantNumeric: 'tabular-nums', userSelect: 'text' }}>{clabe || 'Sin registrar'}</strong>
        </div>
        {!validLink ? <button type="button" disabled={!ready || generating} onClick={generateLink} style={{ ...action, background: '#875361', borderColor: '#875361', color: '#fff', opacity: ready && !generating ? 1 : .5 }}>{generating ? 'Generando enlace…' : 'Crear tarjeta digital'}</button> : <>
          <a href={'https://wa.me/?text=' + encodeURIComponent(linkMessage)} target="_blank" rel="noopener noreferrer" style={{ ...action, display: 'grid', placeItems: 'center', background: '#227a51', borderColor: '#227a51', color: '#fff', textDecoration: 'none' }}>Compartir enlace por WhatsApp</a>
          <button type="button" onClick={copyLink} style={action}>Copiar enlace</button>
          <a href={validLink} target="_blank" rel="noopener noreferrer" style={{ ...action, textAlign: 'center', textDecoration: 'none' }}>Ver tarjeta digital</a>
          <small>Quien tenga este enlace podrá abrir la tarjeta durante 7 días. Compártelo solo con tu clienta.</small>
        </>}
        <button type="button" disabled={!validBank || loading} onClick={copy} style={{ ...action, opacity: validBank && !loading ? 1 : .5 }}>Copiar CLABE</button>
        <button type="button" disabled={!validBank || loading} onClick={() => window.open('https://wa.me/?text=' + encodeURIComponent(clabe), '_blank', 'noopener,noreferrer')} style={{ ...action, background: '#227a51', borderColor: '#227a51', color: '#fff', opacity: validBank && !loading ? 1 : .5 }}>Enviar solo CLABE por WhatsApp</button>
        <button type="button" disabled={!ready} onClick={shareImage} style={{ ...action, opacity: ready ? 1 : .5 }}>Compartir tarjeta como imagen</button>
        <button type="button" disabled={!ready} onClick={() => { try { download(makeCard()) } catch { setFeedback('No se pudo descargar la tarjeta.') } }} style={{ ...action, opacity: ready ? 1 : .5 }}>Descargar tarjeta</button>
        {feedback && <small role="status" style={{ color: '#693d4c' }}>{feedback}</small>}
      </div>
    </dialog>
  </>
}

export default ArtistDashboard
