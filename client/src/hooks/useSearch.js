import { useInfiniteQuery } from "@tanstack/react-query"
import { useAuthFetch } from "./useAuthFetch";
import { getMyPins, getPins, searchKeys } from "../api/search";
import { useSelector } from "react-redux";

export const useSearchPins = (keyword, enabled = true) =>
    useInfiniteQuery({
        queryKey: searchKeys.pins(keyword),
        queryFn: ({ pageParam }) => getPins(keyword, pageParam),
        initialPageParam: undefined,
        getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
        enabled: !!keyword && enabled,
    });

export const useSearchMyPins = (keyword, enabled = true) => {
    const authFetch = useAuthFetch();
    const userId = useSelector((state) => state.auth.user?._id);
    return useInfiniteQuery({
        queryKey: searchKeys.myPins(userId, keyword),
        queryFn: ({ pageParam }) => getMyPins(keyword, authFetch, pageParam),
        initialPageParam: undefined,
        getNextPageParam: (lastPage) => lastPage.nextCursor ?? undefined,
        enabled: !!keyword && !!userId && enabled,
    });
};