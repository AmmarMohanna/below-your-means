import { useId, useLayoutEffect, useRef, useState } from "react";
import AppIcon from "./AppIcon";
import styles from "./payment-account.module.css";

export default function PaymentAccount({ accounts, disabled, income, name, value, onChange }) {
  const id = useId();
  const [local, setLocal] = useState("");
  const selectedOption = useRef(null);
  const selection = value ?? local;

  useLayoutEffect(() => {
    const option = selectedOption.current;
    if (!option) return;
    const row = option.parentElement;
    const left = option.offsetLeft;
    const right = left + option.offsetWidth;
    if (left < row.scrollLeft || option.offsetWidth > row.clientWidth) row.scrollLeft = left;
    else if (right > row.scrollLeft + row.clientWidth) row.scrollLeft = right - row.clientWidth;
  }, [selection, accounts, income]);

  if (!accounts?.length) return null;
  const label = income ? "Deposit into" : "Pay from";
  return (
    <div className={styles.row} role="radiogroup" aria-label={label}>
      <span className={styles.caption}><AppIcon name="money" size={18} />{label}</span>
      <div className={styles.options}>
        {[{ id: "", location: "None" }, ...accounts].map(item => {
          const selected = selection === String(item.id);
          return <label key={item.id} ref={selected ? selectedOption : null} className={styles.option} title={item.id === "" ? "No balance change" : item.location}>
            <input type="radio" name={name || id} value={item.id} checked={selected} disabled={disabled}
              aria-label={item.id === "" ? "None, no balance change" : item.location}
              onChange={event => {
                if (onChange) onChange(event);
                else setLocal(event.target.value);
              }} />
            <span>{selected && <AppIcon name="check" size={15} strokeWidth={2.5} />}{item.location}</span>
          </label>;
        })}
      </div>
    </div>
  );
}
