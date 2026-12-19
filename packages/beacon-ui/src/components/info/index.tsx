import React from 'react'
import { getBeaconMessages } from '@ecadlabs/beacon-types'
import { QRCodeIcon } from '../icons'
import { InfoProps } from '../../ui/common'
import { useBeaconUiAction } from '../../actions/useBeaconUiAction'
import { ActionLink } from '../action-link'

type InfoButtonProps = NonNullable<InfoProps['buttons']>[number]

const InfoButton: React.FC<InfoButtonProps> = ({ label, type, action, onClick }) => {
  const bind = useBeaconUiAction('button', action, onClick, { label })

  return (
    <button
      type="button"
      className={type !== 'secondary' ? 'info-button' : 'info-button-secondary'}
      {...bind}
    >
      {label}
    </button>
  )
}

const ShowQrButton: React.FC<{ onClick: () => unknown }> = ({ onClick }) => {
  const { aria } = getBeaconMessages()
  const bind = useBeaconUiAction('button', { type: 'pairing/showMobileQr' }, onClick, {
    label: aria.showQrCode
  })

  return (
    <button id="qr-code-icon" type="button" aria-label={aria.showQrCode} {...bind}>
      <QRCodeIcon />
    </button>
  )
}

const Info: React.FC<InfoProps> = (props: InfoProps) => (
  <div
    className={`info-wrapper ${props.border ? 'info-border' : ''} ${
      props.onShowQRCodeClick ? 'info-has-qr' : ''
    }`}
  >
    {props.icon && (
      <div
        className={`info-icon ${props.iconBadge ? 'info-badge' : ''}`}
        style={props.bigIcon ? { fontSize: '3.4em' } : {}}
        aria-hidden="true"
      >
        {props.icon}
      </div>
    )}
    <h3 className="info-title">{props.title}</h3>
    {props.description && <div className="info-description">{props.description}</div>}
    {props.data && <pre className="info-data">{props.data}</pre>}
    {Boolean(props.buttons?.length) && (
      <div className="info-buttons">
        {props.buttons?.map((button, index) => (
          <InfoButton key={index} {...button} />
        ))}
      </div>
    )}
    {props.downloadLink && (
      <ActionLink className="downloadLink" href={props.downloadLink.url}>
        {props.downloadLink.label}
      </ActionLink>
    )}
    {props.onShowQRCodeClick && <ShowQrButton onClick={props.onShowQRCodeClick} />}
  </div>
)

export { Info }
