import { useCallback, useRef } from "react";
import { useDispatch, useSelector } from "react-redux";
import { useModal } from "../contexts/ModalContext";
import { login, logout } from "../store/authSlice";
import { BASE_URL } from "../api/config";

export class AuthExpiredError extends Error { }

let refreshPromise = null; // 모듈 레벨: 동시 401 합치기

export function useAuthFetch() {
    const dispatch = useDispatch();
    const accessToken = useSelector((state) => state.auth.accessToken);
    const { closeAllModals, showLogin } = useModal();

    const tokenRef = useRef(accessToken);
    tokenRef.current = accessToken;

    return useCallback(async (url, options = {}) => {
        const send = (token) =>
            fetch(url, {
                ...options,
                headers: { ...options.headers, Authorization: `Bearer ${token}` },
            });

        const res = await send(tokenRef.current);
        if (res.status !== 401) return res;

        refreshPromise ??= (async () => {
            const r = await fetch(`${BASE_URL}/auth/refresh`, {
                method: 'POST',
                credentials: 'include',
            });

            if (r.status === 401 || r.status === 403) {
                const body = await r.json().catch(() => ({}));
                throw new AuthExpiredError(body.error);
            }

            if (!r.ok) throw new Error(`토큰 갱신 실패 (${r.status})`);

            const data = await r.json();
            dispatch(login(data));
            localStorage.setItem('auth', JSON.stringify(data));
            return data;
        })().finally(() => { refreshPromise = null; });

        try {
            const data = await refreshPromise;
            return send(data.accessToken);
        } catch (e) {
            if (e instanceof AuthExpiredError) {
                dispatch(logout());
                localStorage.removeItem('auth');
                closeAllModals();
                showLogin();
            }
            throw e;
        }
    }, [dispatch, closeAllModals, showLogin]);
}