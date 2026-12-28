import type { PortalActivationCode } from '@asepsico/contracts';
import QrCode from './QrCode';
import { activationUrl, formatTime } from '@/lib/portal-signup';

type Props = {
  activation: PortalActivationCode;
  /** Origen de la web (window.location.origin), para componer el enlace. */
  origin: string;
  /** Ya tenía contraseña: el código es para poner otra. */
  isReset?: boolean;
};

/**
 * Código para que el paciente elija su contraseña. Condición de Argos (delivery IN_PERSON_ONLY): se da en
 * persona o en pantalla compartida, escaneando el QR desde esta pantalla. No hay ningún botón de enviar,
 * copiar ni compartir; el enlace en texto solo está como último recurso, plegado.
 */
export default function ActivationHandoff({ activation, origin, isReset }: Props) {
  const url = activationUrl(origin, activation.token);
  return (
    <div className="ps-handoff">
      <div className="ps-handoff-qr">
        <QrCode value={url} label="Código QR para elegir la contraseña del portal" size={220} />
      </div>
      <div className="ps-handoff-copy">
        <ol className="ps-steps">
          <li>Pide que abra la cámara de su móvil y escanee este código.</li>
          <li>En su móvil verá su correo y elegirá su contraseña. Nadie más la conocerá.</li>
          <li>Cuando te diga que ha terminado, cierra esta ventana.</li>
        </ol>
        <p className="ps-handoff-expiry">
          Vale una sola vez y caduca <strong>a las {formatTime(activation.expiresAt)}</strong>.
        </p>
        {isReset && <p className="ps-handoff-expiry">Su contraseña de ahora sirve hasta que use el código. Al usarlo, deja de valer y se cierran las sesiones que tenga abiertas: díselo.</p>}
        <p className="ps-handoff-warning" role="note">
          Este código es solo para el paciente o su tutor: no lo uses tú. Quien lo use podría ver también mensajes anteriores a tu proceso. Enséñalo en persona o
          en pantalla compartida durante la sesión, y no lo mandes por correo ni por mensajería.
        </p>
        <details className="ps-details">
          <summary>No puede escanearlo</summary>
          <p>Que escriba esta dirección en el navegador de su móvil:</p>
          <p className="ps-url" translate="no">{url}</p>
        </details>
      </div>
    </div>
  );
}
