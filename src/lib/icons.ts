/** Lucide (ISC). Used by Astro components and Solid islands alike. */
import search from "lucide-static/icons/search.svg?raw";
import user from "lucide-static/icons/user.svg?raw";
import heart from "lucide-static/icons/heart.svg?raw";
import shoppingBag from "lucide-static/icons/shopping-bag.svg?raw";
import menu from "lucide-static/icons/menu.svg?raw";
import x from "lucide-static/icons/x.svg?raw";
import chevronDown from "lucide-static/icons/chevron-down.svg?raw";
import chevronRight from "lucide-static/icons/chevron-right.svg?raw";
import chevronLeft from "lucide-static/icons/chevron-left.svg?raw";
import plus from "lucide-static/icons/plus.svg?raw";
import minus from "lucide-static/icons/minus.svg?raw";
import trash2 from "lucide-static/icons/trash-2.svg?raw";
import truck from "lucide-static/icons/truck.svg?raw";
import rotateCcw from "lucide-static/icons/rotate-ccw.svg?raw";
import ruler from "lucide-static/icons/ruler.svg?raw";
import shieldCheck from "lucide-static/icons/shield-check.svg?raw";
import packageIcon from "lucide-static/icons/package.svg?raw";
import check from "lucide-static/icons/check.svg?raw";
import circleAlert from "lucide-static/icons/circle-alert.svg?raw";
import info from "lucide-static/icons/info.svg?raw";
import arrowRight from "lucide-static/icons/arrow-right.svg?raw";
import slidersHorizontal from "lucide-static/icons/sliders-horizontal.svg?raw";
import upload from "lucide-static/icons/upload.svg?raw";
import download from "lucide-static/icons/download.svg?raw";
import image from "lucide-static/icons/image.svg?raw";
import pencil from "lucide-static/icons/pencil.svg?raw";
import copy from "lucide-static/icons/copy.svg?raw";
import archive from "lucide-static/icons/archive.svg?raw";
import eye from "lucide-static/icons/eye.svg?raw";
import logOut from "lucide-static/icons/log-out.svg?raw";
import settings from "lucide-static/icons/settings.svg?raw";
import layoutDashboard from "lucide-static/icons/layout-dashboard.svg?raw";
import boxes from "lucide-static/icons/boxes.svg?raw";
import tag from "lucide-static/icons/tag.svg?raw";
import percent from "lucide-static/icons/percent.svg?raw";
import users from "lucide-static/icons/users.svg?raw";
import mail from "lucide-static/icons/mail.svg?raw";
import folderTree from "lucide-static/icons/folder-tree.svg?raw";
import layers from "lucide-static/icons/layers.svg?raw";
import factory from "lucide-static/icons/factory.svg?raw";
import receipt from "lucide-static/icons/receipt.svg?raw";
import undo2 from "lucide-static/icons/undo-2.svg?raw";
import arrowUp from "lucide-static/icons/arrow-up.svg?raw";
import arrowDown from "lucide-static/icons/arrow-down.svg?raw";
import gripVertical from "lucide-static/icons/grip-vertical.svg?raw";
import externalLink from "lucide-static/icons/external-link.svg?raw";
import phone from "lucide-static/icons/phone.svg?raw";
import mapPin from "lucide-static/icons/map-pin.svg?raw";
import store from "lucide-static/icons/store.svg?raw";

export const ICONS = {
	"search": search,
	"user": user,
	"heart": heart,
	"shopping-bag": shoppingBag,
	"menu": menu,
	"x": x,
	"chevron-down": chevronDown,
	"chevron-right": chevronRight,
	"chevron-left": chevronLeft,
	"plus": plus,
	"minus": minus,
	"trash-2": trash2,
	"truck": truck,
	"rotate-ccw": rotateCcw,
	"ruler": ruler,
	"shield-check": shieldCheck,
	"package": packageIcon,
	"check": check,
	"circle-alert": circleAlert,
	"info": info,
	"arrow-right": arrowRight,
	"sliders-horizontal": slidersHorizontal,
	"upload": upload,
	"download": download,
	"image": image,
	"pencil": pencil,
	"copy": copy,
	"archive": archive,
	"eye": eye,
	"log-out": logOut,
	"settings": settings,
	"layout-dashboard": layoutDashboard,
	"boxes": boxes,
	"tag": tag,
	"percent": percent,
	"users": users,
	"mail": mail,
	"folder-tree": folderTree,
	"layers": layers,
	"factory": factory,
	"receipt": receipt,
	"undo-2": undo2,
	"arrow-up": arrowUp,
	"arrow-down": arrowDown,
	"grip-vertical": gripVertical,
	"external-link": externalLink,
	"phone": phone,
	"map-pin": mapPin,
	"store": store,
};

export type IconName = keyof typeof ICONS;
