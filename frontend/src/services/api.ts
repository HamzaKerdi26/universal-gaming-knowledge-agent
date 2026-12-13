import axios from "axios";
import {
  clearAuthToken,
  getAuthToken,
  notifyAuthSessionExpired,
} from "./authTokenStorage";

const DEV_API_BASE_URL = "http://localhost:5000/api";
const baseURL = import.meta.env.VITE_API_BASE_URL ?? DEV_API_BASE_URL;

if (import.meta.env.PROD && !import.meta.env.VITE_API_BASE_URL) {
  throw new Error(
    "VITE_API_BASE_URL must be defined in production (e.g., https://your-frontend-domain.example.com/api). " +
      "Without it, the frontend would fall back to " +
      DEV_API_BASE_URL +
      "."
  );
}

export const apiClient = axios.create({
  baseURL,
  headers: {
    "Content-Type": "application/json",
  },
});

apiClient.interceptors.request.use((config) => {
  const token = getAuthToken();
  if (token) config.headers.Authorization = `Bearer ${token}`;
  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  (error: unknown) => {
    if (
      axios.isAxiosError(error) &&
      error.response?.status === 401 &&
      error.config?.headers?.Authorization
    ) {
      clearAuthToken();
      notifyAuthSessionExpired();
    }
    return Promise.reject(error);
  }
);
