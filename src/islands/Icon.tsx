import { ICONS, type IconName } from "../lib/icons";

export default function Icon(props: { name: IconName; class?: string }) {
	return <span class={["icon", props.class]} aria-hidden="true" innerHTML={ICONS[props.name]} />;
}
