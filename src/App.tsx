import React, { useState, useEffect, useCallback, useRef, Component, ErrorInfo, ReactNode } from 'react';
import { 
  FileText, Upload, Settings, History, Download, Trash2, Check, X, AlertCircle, 
  Loader2, Plus, ShieldCheck, Zap, Cpu, HardDrive, Grid, Clock, Layers, 
  Scissors, FileSearch, Wrench, Image as ImageIcon, Type, Move, Sparkles,
  Eye, Save, FileType, Languages, ArrowRight, LogOut, User as UserIcon
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { useDropzone } from 'react-dropzone';
import { PDFDocument, rgb, degrees } from 'pdf-lib';
import { jsPDF } from 'jspdf';
import { GoogleGenAI } from "@google/genai";
import { createWorker } from 'tesseract.js';
import imageCompression from 'browser-image-compression';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import * as pdfjs from 'pdfjs-dist';
import confetti from 'canvas-confetti';
import { auth, googleProvider, db } from './firebase';
import { 
  signInWithPopup, 
  signOut, 
  onAuthStateChanged, 
  User,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  updateProfile,
  sendPasswordResetEmail
} from 'firebase/auth';
import { 
  collection, 
  doc, 
  setDoc, 
  getDoc, 
  getDocs, 
  onSnapshot, 
  query, 
  where, 
  orderBy, 
  getDocFromServer,
  Timestamp,
  deleteDoc,
  addDoc
} from 'firebase/firestore';

// Set up PDF.js worker
pdfjs.GlobalWorkerOptions.workerSrc = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${pdfjs.version}/pdf.worker.min.js`;

// Utility for tailwind classes
function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Types
type ToolType = 'compress' | 'merge' | 'split' | 'ocr' | 'rearrange' | 'repair' | 'grayscale' | 'images-to-pdf';
type OutputFormat = 'pdf' | 'jpg' | 'png' | 'docx';

interface HistoryItem {
  id: string;
  name: string;
  type: ToolType;
  timestamp: number;
  originalSize: number;
  newSize?: number;
  status: 'completed' | 'failed';
  blobUrl?: string;
  blobType?: string;
}

interface AppSettings {
  compressionLevel: 'none' | 'low' | 'medium' | 'high';
  ocrLanguage: string;
  theme: 'light' | 'dark' | 'system';
  autoDownload: boolean;
  performanceMode: boolean;
}

interface FilePreview {
  url: string;
  type: 'pdf' | 'image';
  thumbnail?: string;
}

enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId: string | undefined;
    email: string | null | undefined;
    emailVerified: boolean | undefined;
    isAnonymous: boolean | undefined;
    tenantId: string | null | undefined;
    providerInfo: {
      providerId: string;
      displayName: string | null;
      email: string | null;
      photoUrl: string | null;
    }[];
  }
}

const handleFirestoreError = (error: unknown, operationType: OperationType, path: string | null) => {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo: auth.currentUser?.providerData.map(provider => ({
        providerId: provider.providerId,
        displayName: provider.displayName,
        email: provider.email,
        photoUrl: provider.photoURL
      })) || []
    },
    operationType,
    path
  }
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

class ErrorBoundary extends React.Component<any, any> {
  constructor(props: any) {
    super(props);
    (this as any).state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
    console.error("ErrorBoundary caught an error", error, errorInfo);
  }

  render() {
    const state = (this as any).state;
    if (state.hasError) {
      let errorMessage = "Something went wrong.";
      try {
        const parsedError = JSON.parse(state.error?.message || "");
        if (parsedError.error) {
          errorMessage = `Firestore Error: ${parsedError.error} during ${parsedError.operationType} on ${parsedError.path}`;
        }
      } catch (e) {
        errorMessage = state.error?.message || errorMessage;
      }

      return (
        <div className="min-h-screen flex items-center justify-center bg-red-50 p-6">
          <div className="bg-white p-8 rounded-xl shadow-lg border border-red-200 max-w-md w-full text-center">
            <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center text-red-600 mx-auto mb-6">
              <AlertCircle size={32} />
            </div>
            <h1 className="text-2xl font-bold text-gray-900 mb-2">Oops!</h1>
            <p className="text-gray-600 mb-6">{errorMessage}</p>
            <button 
              onClick={() => window.location.reload()}
              className="w-full py-3 bg-red-600 text-white rounded-lg font-bold hover:bg-red-700 transition-all"
            >
              Reload Application
            </button>
          </div>
        </div>
      );
    }

    return (this as any).props.children;
  }
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppContent />
    </ErrorBoundary>
  );
}

function AppContent() {
  const [activeTab, setActiveTab] = useState<'tools' | 'history' | 'settings'>('tools');
  const [selectedTool, setSelectedTool] = useState<ToolType | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [previews, setPreviews] = useState<Record<string, FilePreview>>({});
  const [isProcessing, setIsProcessing] = useState(false);
  const [progress, setProgress] = useState(0);
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [settings, setSettings] = useState<AppSettings>({
    compressionLevel: 'none',
    ocrLanguage: 'eng',
    theme: 'light',
    autoDownload: true,
    performanceMode: false
  });

  useEffect(() => {
    if (settings.theme === 'dark') {
      document.documentElement.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
    }
  }, [settings.theme]);

  const [targetSize, setTargetSize] = useState<number>(500); // in KB
  const [outputFormat, setOutputFormat] = useState<OutputFormat>('pdf');
  const [aiAnalysis, setAiAnalysis] = useState<string | null>(null);
  const [isAiAnalyzing, setIsAiAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pdfPages, setPdfPages] = useState<{ id: string, thumbnail: string, originalIndex: number }[]>([]);
  const [splitRange, setSplitRange] = useState<string>('1');
  const [isExtractingPages, setIsExtractingPages] = useState(false);
  const [previewData, setPreviewData] = useState<{ url: string, type: 'pdf' | 'image', name: string } | null>(null);
  const [policyView, setPolicyView] = useState<'privacy' | 'terms' | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [isAuthLoading, setIsAuthLoading] = useState(true);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSuccess, setAuthSuccess] = useState<string | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setIsAuthLoading(false);
    });
    return () => unsubscribe();
  }, []);

  // Test Firestore connection
  useEffect(() => {
    async function testConnection() {
      try {
        await getDocFromServer(doc(db, 'test', 'connection'));
        setConnectionError(null);
      } catch (error) {
        if(error instanceof Error && error.message.includes('the client is offline')) {
          setConnectionError("Firestore is offline. Please check your configuration.");
        } else if (error instanceof Error && error.message.includes('unavailable')) {
          setConnectionError("Cloud Firestore backend is unavailable. Please ensure you have created the database in your Firebase console.");
        }
      }
    }
    testConnection();
  }, []);

  const handleLogin = async () => {
    setAuthError(null);
    setIsProcessing(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (error: any) {
      console.error("Login failed:", error);
      setAuthError(error.message || "Failed to sign in with Google.");
    } finally {
      setIsProcessing(false);
    }
  };

  const handleLogout = async () => {
    try {
      await signOut(auth);
    } catch (error) {
      console.error("Logout failed:", error);
    }
  };

  const handleEmailAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setIsProcessing(true);
    try {
      if (authMode === 'signup') {
        const userCredential = await createUserWithEmailAndPassword(auth, email, password);
        await updateProfile(userCredential.user, { displayName });
      } else {
        await signInWithEmailAndPassword(auth, email, password);
      }
    } catch (err: any) {
      console.error("Email auth error:", err);
      setAuthError(err.message || "Authentication failed.");
    } finally {
      setIsProcessing(false);
    }
  };

  const handleForgotPassword = async () => {
    if (!email) {
      setAuthError("Please enter your email address first.");
      return;
    }
    setAuthError(null);
    setAuthSuccess(null);
    try {
      await sendPasswordResetEmail(auth, email);
      setAuthSuccess("Password reset email sent! Check your inbox.");
    } catch (err: any) {
      console.error("Reset error:", err);
      setAuthError(err.message || "Failed to send reset email.");
    }
  };

  // Lazy initialization for Gemini AI
  const getAi = () => {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      throw new Error("Gemini API Key is missing. Please set GEMINI_API_KEY in your environment variables.");
    }
    return new GoogleGenAI({ apiKey });
  };

  // Helper to check if file is a valid PDF
  const isValidPDF = async (file: File) => {
    if (file.type === 'application/pdf') return true;
    try {
      const headerBuffer = await file.slice(0, 5).arrayBuffer();
      const header = new TextDecoder().decode(headerBuffer);
      return header.startsWith('%PDF-');
    } catch (e) {
      return false;
    }
  };

  // Generate previews for files
  const generatePreview = async (file: File) => {
    if (file.type.startsWith('image/')) {
      const url = URL.createObjectURL(file);
      setPreviews(prev => ({ ...prev, [file.name]: { url, type: 'image', thumbnail: url } }));
    } else if (await isValidPDF(file)) {
      const url = URL.createObjectURL(file);
      try {
        const arrayBuffer = await file.arrayBuffer();
        const loadingTask = pdfjs.getDocument({ data: arrayBuffer });
        const pdf = await loadingTask.promise;
        const page = await pdf.getPage(1);
        const viewport = page.getViewport({ scale: 0.2 });
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        canvas.height = viewport.height;
        canvas.width = viewport.width;
        await page.render({ canvasContext: context!, viewport }).promise;
        const thumbnail = canvas.toDataURL();
        setPreviews(prev => ({ ...prev, [file.name]: { url, type: 'pdf', thumbnail } }));
      } catch (e) {
        console.error('PDF preview failed:', e);
        setPreviews(prev => ({ ...prev, [file.name]: { url, type: 'pdf' } }));
      }
    }
  };

  // Sync history with Firestore
  useEffect(() => {
    if (!user) return;

    const path = `users/${user.uid}/history`;
    const q = query(collection(db, path), orderBy('timestamp', 'desc'));

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const items = snapshot.docs.map(doc => ({
        id: doc.id,
        ...doc.data()
      })) as HistoryItem[];
      setHistory(items);
    }, (error) => {
      handleFirestoreError(error, OperationType.GET, path);
    });

    return () => unsubscribe();
  }, [user]);

  // Load history from localStorage (fallback for non-logged in users)
  useEffect(() => {
    if (user) return;
    const savedHistory = localStorage.getItem('pdf_compressor_history');
    if (savedHistory) {
      setHistory(JSON.parse(savedHistory));
    }
  }, [user]);

  // Save history to localStorage (fallback for non-logged in users)
  useEffect(() => {
    if (user) return;
    localStorage.setItem('pdf_compressor_history', JSON.stringify(history));
  }, [history, user]);

  // Extract all pages for rearrange tool
  const extractPdfPages = async (file: File) => {
    if (!await isValidPDF(file)) return;
    setIsExtractingPages(true);
    try {
      const arrayBuffer = await file.arrayBuffer();
      const loadingTask = pdfjs.getDocument({ data: arrayBuffer });
      const pdf = await loadingTask.promise;
      const pages = [];
      
      for (let i = 1; i <= pdf.numPages; i++) {
        const page = await pdf.getPage(i);
        const viewport = page.getViewport({ scale: 0.3 });
        const canvas = document.createElement('canvas');
        const context = canvas.getContext('2d');
        canvas.height = viewport.height;
        canvas.width = viewport.width;
        await page.render({ canvasContext: context!, viewport }).promise;
        pages.push({
          id: Math.random().toString(36).substr(2, 9),
          thumbnail: canvas.toDataURL(),
          originalIndex: i - 1
        });
        setProgress(Math.round((i / pdf.numPages) * 100));
      }
      setPdfPages(pages);
    } catch (e) {
      console.error('Failed to extract PDF pages:', e);
      setError("Failed to read PDF pages for rearranging.");
    } finally {
      setIsExtractingPages(false);
      setProgress(0);
    }
  };

  useEffect(() => {
    if (selectedTool === 'rearrange' && files.length > 0) {
      extractPdfPages(files[0]);
    } else {
      setPdfPages([]);
    }
  }, [selectedTool, files]);

  const onDrop = useCallback((acceptedFiles: File[]) => {
    setFiles(prev => [...prev, ...acceptedFiles]);
    acceptedFiles.forEach(generatePreview);
    setError(null);
  }, []);

  const { getRootProps, getInputProps, isDragActive } = useDropzone({ 
    onDrop,
    accept: {
      'application/pdf': ['.pdf'],
      'image/*': ['.png', '.jpg', '.jpeg']
    }
  } as any);

  const removeFile = (index: number) => {
    const file = files[index];
    if (previews[file.name]) {
      const preview = previews[file.name];
      if (preview && preview.url) {
        URL.revokeObjectURL(preview.url);
      }
      setPreviews(prev => {
        const newPreviews = { ...prev };
        delete newPreviews[file.name];
        return newPreviews;
      });
    }
    setFiles(prev => prev.filter((_, i) => i !== index));
    if (files.length <= 1) setError(null);
  };

  const clearFiles = () => {
    Object.values(previews).forEach((p: FilePreview) => {
      if (p && p.url) {
        URL.revokeObjectURL(p.url);
      }
    });
    setPreviews({});
    setFiles([]);
    setError(null);
  };

  const addToHistory = async (item: Omit<HistoryItem, 'id' | 'timestamp'>) => {
    const newItem: HistoryItem = {
      ...item,
      id: Math.random().toString(36).substr(2, 9),
      timestamp: Date.now()
    };

    if (user) {
      const path = `users/${user.uid}/history`;
      try {
        await addDoc(collection(db, path), {
          ...item,
          timestamp: Date.now()
        });
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, path);
      }
    } else {
      setHistory(prev => [newItem, ...prev]);
    }
  };

  const deleteFromHistory = async (id: string) => {
    if (user) {
      const path = `users/${user.uid}/history/${id}`;
      try {
        await deleteDoc(doc(db, `users/${user.uid}/history`, id));
      } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, path);
      }
    } else {
      setHistory(prev => prev.filter(h => h.id !== id));
    }
  };

  const handleProcess = async () => {
    if (files.length === 0 || !selectedTool) return;

    setIsProcessing(true);
    setProgress(0);
    setError(null);

    try {
      // Validate files based on tool
      if (['merge', 'split', 'grayscale', 'compress'].includes(selectedTool)) {
        for (const file of files) {
          const isPdf = await isValidPDF(file);
          const isImage = file.type.includes('image');
          
          if (!isPdf && !isImage) {
            throw new Error(`Invalid file format: ${file.name} is not a supported document or image.`);
          }
          
          if (['split'].includes(selectedTool) && !isPdf) {
            throw new Error(`The ${selectedTool} tool only supports PDF files.`);
          }
        }
      }

      // Simulate progress
      const interval = setInterval(() => {
        setProgress(prev => {
          if (prev >= 90) {
            clearInterval(interval);
            return 90;
          }
          return prev + 10;
        });
      }, 300);

      let resultBlob: Blob | null = null;
      let resultName = `processed_${Date.now()}`;

      if (selectedTool === 'merge') {
        const mergedPdf = await PDFDocument.create();
        for (const file of files) {
          const isPdf = await isValidPDF(file);
          const arrayBuffer = await file.arrayBuffer();
          
          if (isPdf) {
            try {
              const pdf = await PDFDocument.load(arrayBuffer);
              const copiedPages = await mergedPdf.copyPages(pdf, pdf.getPageIndices());
              copiedPages.forEach((page) => mergedPdf.addPage(page));
            } catch (e) {
              throw new Error(`Failed to load ${file.name}. The file might be corrupted or is not a valid PDF.`);
            }
          } else if (file.type.includes('image')) {
            try {
              let image;
              const arrayBuffer = await file.arrayBuffer();
              
              // Try direct embedding first for standard formats
              try {
                if (file.type === 'image/jpeg' || file.type === 'image/jpg') {
                  image = await mergedPdf.embedJpg(arrayBuffer);
                } else if (file.type === 'image/png') {
                  image = await mergedPdf.embedPng(arrayBuffer);
                }
              } catch (embedErr) {
                console.warn(`Direct embedding failed for ${file.name}, falling back to canvas:`, embedErr);
              }

              // Fallback to canvas for other formats or if direct embedding failed
              if (!image) {
                const img = await new Promise<HTMLImageElement>((resolve, reject) => {
                  const i = new Image();
                  const url = URL.createObjectURL(file);
                  i.onload = () => { URL.revokeObjectURL(url); resolve(i); };
                  i.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`Failed to load image ${file.name}`)); };
                  i.src = url;
                });
                const canvas = document.createElement('canvas');
                canvas.width = img.width;
                canvas.height = img.height;
                const ctx = canvas.getContext('2d');
                if (!ctx) throw new Error("Could not get canvas context");
                ctx.drawImage(img, 0, 0);
                const jpegBlob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
                if (!jpegBlob) throw new Error("Failed to convert image to JPEG");
                image = await mergedPdf.embedJpg(await jpegBlob.arrayBuffer());
              }

              if (image) {
                const page = mergedPdf.addPage([image.width, image.height]);
                page.drawImage(image, {
                  x: 0,
                  y: 0,
                  width: image.width,
                  height: image.height,
                });
              }
            } catch (e: any) {
              throw new Error(`Failed to process image ${file.name}: ${e.message}`);
            }
          }
        }
        const pdfBytes = await mergedPdf.save();
        resultBlob = new Blob([pdfBytes], { type: 'application/pdf' });
        resultName = `merged_${Date.now()}.pdf`;
      } else if (selectedTool === 'images-to-pdf') {
        const doc = new jsPDF();
        for (let i = 0; i < files.length; i++) {
          const file = files[i];
          if (!file.type.includes('image')) {
            throw new Error(`File ${file.name} is not an image. Images to PDF tool only supports image files.`);
          }
          
          // Use canvas to normalize image and get a safe data URL for jsPDF
          const imageData = await new Promise<string>((resolve, reject) => {
            const img = new Image();
            const url = URL.createObjectURL(file);
            img.onload = () => {
              URL.revokeObjectURL(url);
              const canvas = document.createElement('canvas');
              canvas.width = img.width;
              canvas.height = img.height;
              const ctx = canvas.getContext('2d');
              if (!ctx) {
                reject(new Error("Canvas context failed"));
                return;
              }
              ctx.drawImage(img, 0, 0);
              resolve(canvas.toDataURL('image/jpeg', 0.9));
            };
            img.onerror = () => {
              URL.revokeObjectURL(url);
              reject(new Error(`Failed to load image ${file.name}`));
            };
            img.src = url;
          });
          
          if (i > 0) doc.addPage();
          doc.addImage(imageData, 'JPEG', 10, 10, 190, 277);
        }
        const pdfOutput = doc.output('blob');
        resultBlob = pdfOutput;
        resultName = `images_${Date.now()}.pdf`;
      } else if (selectedTool === 'ocr') {
        const worker = await createWorker(settings.ocrLanguage);
        let fullText = '';
        for (const file of files) {
          const { data: { text } } = await worker.recognize(file);
          fullText += text + '\n\n';
        }
        await worker.terminate();
        
        if (outputFormat === 'docx') {
          // Simple text to docx simulation (actually just text for now as docx is complex)
          resultBlob = new Blob([fullText], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
          resultName = `ocr_result_${Date.now()}.docx`;
        } else {
          resultBlob = new Blob([fullText], { type: 'text/plain' });
          resultName = `ocr_result_${Date.now()}.txt`;
        }
      } else if (selectedTool === 'rearrange') {
        if (pdfPages.length === 0) throw new Error("No pages selected to rearrange.");
        const file = files[0];
        const arrayBuffer = await file.arrayBuffer();
        const pdfDoc = await PDFDocument.load(arrayBuffer);
        const newPdf = await PDFDocument.create();
        
        const indices = pdfPages.map(p => p.originalIndex);
        const copiedPages = await newPdf.copyPages(pdfDoc, indices);
        copiedPages.forEach(page => newPdf.addPage(page));
        
        const pdfBytes = await newPdf.save();
        resultBlob = new Blob([pdfBytes], { type: 'application/pdf' });
        resultName = `rearranged_${file.name}`;
      } else if (selectedTool === 'repair') {
        const file = files[0];
        const isPdf = await isValidPDF(file);
        if (!isPdf) throw new Error("Repair tool requires a PDF file.");
        
        const arrayBuffer = await file.arrayBuffer();
        // pdf-lib's load() with ignoreEncryption or just re-saving can often "repair" minor issues
        const pdfDoc = await PDFDocument.load(arrayBuffer, { ignoreEncryption: true });
        const pdfBytes = await pdfDoc.save();
        resultBlob = new Blob([pdfBytes], { type: 'application/pdf' });
        resultName = `repaired_${file.name}`;
      } else if (selectedTool === 'split') {
        const file = files[0];
        const isPdf = await isValidPDF(file);
        if (!isPdf) throw new Error("Split tool requires a valid PDF file.");

        const arrayBuffer = await file.arrayBuffer();
        let pdfDoc;
        try {
          pdfDoc = await PDFDocument.load(arrayBuffer);
        } catch (e) {
          throw new Error(`Failed to load ${file.name}. It might not be a valid PDF.`);
        }
        
        const newPdf = await PDFDocument.create();
        
        // Parse split range (e.g., "1-3, 5, 7-10")
        const pagesToExtract: number[] = [];
        const totalPages = pdfDoc.getPageCount();
        
        const parts = splitRange.split(',').map(p => p.trim());
        for (const part of parts) {
          if (part.includes('-')) {
            const [start, end] = part.split('-').map(n => parseInt(n.trim()));
            if (!isNaN(start) && !isNaN(end)) {
              for (let i = Math.max(1, start); i <= Math.min(totalPages, end); i++) {
                pagesToExtract.push(i - 1);
              }
            }
          } else {
            const page = parseInt(part);
            if (!isNaN(page) && page >= 1 && page <= totalPages) {
              pagesToExtract.push(page - 1);
            }
          }
        }

        if (pagesToExtract.length === 0) {
          // Default to first page if range is invalid
          pagesToExtract.push(0);
        }
        
        const copiedPages = await newPdf.copyPages(pdfDoc, pagesToExtract);
        copiedPages.forEach(page => newPdf.addPage(page));
        
        const pdfBytes = await newPdf.save();
        resultBlob = new Blob([pdfBytes], { type: 'application/pdf' });
        resultName = `split_${splitRange.replace(/ /g, '_')}_${file.name}`;
      } else if (selectedTool === 'grayscale') {
        const file = files[0];
        const isPdf = await isValidPDF(file);
        
        if (isPdf) {
          const arrayBuffer = await file.arrayBuffer();
          const loadingTask = pdfjs.getDocument({ data: arrayBuffer });
          const pdf = await loadingTask.promise;
          const newPdf = await PDFDocument.create();
          
          for (let i = 1; i <= pdf.numPages; i++) {
            const page = await pdf.getPage(i);
            const viewport = page.getViewport({ scale: 2.0 });
            const canvas = document.createElement('canvas');
            const context = canvas.getContext('2d');
            canvas.height = viewport.height;
            canvas.width = viewport.width;
            
            await page.render({ canvasContext: context!, viewport }).promise;
            
            // Convert to grayscale on canvas
            const imageData = context!.getImageData(0, 0, canvas.width, canvas.height);
            const data = imageData.data;
            for (let j = 0; j < data.length; j += 4) {
              const avg = (data[j] + data[j + 1] + data[j + 2]) / 3;
              data[j] = avg;
              data[j + 1] = avg;
              data[j + 2] = avg;
            }
            context!.putImageData(imageData, 0, 0);
            
            const grayscaleImage = await newPdf.embedJpg(canvas.toDataURL('image/jpeg', 0.8));
            const newPage = newPdf.addPage([grayscaleImage.width, grayscaleImage.height]);
            newPage.drawImage(grayscaleImage, {
              x: 0,
              y: 0,
              width: grayscaleImage.width,
              height: grayscaleImage.height,
            });
            setProgress(Math.round((i / pdf.numPages) * 100));
          }
          
          const pdfBytes = await newPdf.save();
          resultBlob = new Blob([pdfBytes], { type: 'application/pdf' });
          resultName = `grayscale_${file.name}`;
        } else if (file.type.includes('image')) {
          const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const i = new Image();
            const url = URL.createObjectURL(file);
            i.onload = () => { URL.revokeObjectURL(url); resolve(i); };
            i.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`Failed to load image ${file.name}`)); };
            i.src = url;
          });
          const canvas = document.createElement('canvas');
          canvas.width = img.width;
          canvas.height = img.height;
          const ctx = canvas.getContext('2d');
          if (ctx) {
            ctx.filter = 'grayscale(100%)';
            ctx.drawImage(img, 0, 0);
            const blob = await new Promise<Blob | null>((resolve, reject) => {
              canvas.toBlob((b) => {
                if (b) resolve(b);
                else reject(new Error("Failed to create blob from canvas"));
              }, file.type);
            });
            if (blob) {
              resultBlob = blob;
              resultName = `grayscale_${file.name}`;
            }
          }
        } else {
          throw new Error("Grayscale tool requires a PDF or Image file.");
        }
      } else if (selectedTool === 'compress') {
        const file = files[0];
        
        if (settings.compressionLevel === 'none') {
          resultBlob = file;
          resultName = `original_${file.name}`;
        } else if (file.type.includes('image')) {
          try {
            resultBlob = await imageCompression(file, {
              maxSizeMB: targetSize / 1024,
              maxWidthOrHeight: 1920,
              useWebWorker: true
            });
          } catch (compressionErr: any) {
            console.warn(`imageCompression failed for ${file.name}, falling back to canvas:`, compressionErr);
            // Fallback to manual canvas compression if library fails
            const img = await new Promise<HTMLImageElement>((resolve, reject) => {
              const i = new Image();
              const url = URL.createObjectURL(file);
              i.onload = () => { URL.revokeObjectURL(url); resolve(i); };
              i.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`Failed to load image ${file.name}`)); };
              i.src = url;
            });
            const canvas = document.createElement('canvas');
            // Simple resize if too large
            const maxDim = 1920;
            let width = img.width;
            let height = img.height;
            if (width > maxDim || height > maxDim) {
              if (width > height) {
                height = (height / width) * maxDim;
                width = maxDim;
              } else {
                width = (width / height) * maxDim;
                height = maxDim;
              }
            }
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            if (!ctx) throw new Error("Could not get canvas context");
            ctx.drawImage(img, 0, 0, width, height);
            const quality = settings.compressionLevel === 'high' ? 0.5 : settings.compressionLevel === 'medium' ? 0.7 : 0.9;
            const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
            if (!blob) throw new Error("Failed to compress image via canvas");
            resultBlob = blob;
          }
          resultName = `compressed_${file.name}`;
        } else {
          const isPdf = await isValidPDF(file);
          if (!isPdf) throw new Error("Compression tool requires a valid PDF or Image file.");

          const arrayBuffer = await file.arrayBuffer();
          let pdfDoc;
          try {
            pdfDoc = await PDFDocument.load(arrayBuffer);
          } catch (e) {
            throw new Error(`Failed to load ${file.name}. It might not be a valid PDF.`);
          }
          const pdfBytes = await pdfDoc.save();
          resultBlob = new Blob([pdfBytes], { type: 'application/pdf' });
          resultName = `compressed_${file.name}`;
        }
      }

      if (resultBlob) {
        // Universal Output Format Conversion
        if ((outputFormat === 'jpg' || outputFormat === 'png') && resultBlob.type === 'application/pdf') {
          const arrayBuffer = await resultBlob.arrayBuffer();
          const loadingTask = pdfjs.getDocument({ data: arrayBuffer });
          const pdf = await loadingTask.promise;
          const page = await pdf.getPage(1);
          const viewport = page.getViewport({ scale: 2.0 });
          const canvas = document.createElement('canvas');
          const context = canvas.getContext('2d');
          canvas.height = viewport.height;
          canvas.width = viewport.width;
          await page.render({ canvasContext: context!, viewport }).promise;
          const dataUrl = canvas.toDataURL(`image/${outputFormat === 'jpg' ? 'jpeg' : 'png'}`);
          const response = await fetch(dataUrl);
          resultBlob = await response.blob();
          resultName = resultName.replace(/\.pdf$/, `.${outputFormat}`);
        } else if (outputFormat === 'pdf' && resultBlob.type === 'text/plain') {
          const text = await resultBlob.text();
          const doc = new jsPDF();
          const splitText = doc.splitTextToSize(text, 180);
          doc.text(splitText, 10, 10);
          resultBlob = doc.output('blob');
          resultName = resultName.replace(/\.txt$/, '.pdf');
        } else if (outputFormat === 'docx' && resultBlob.type === 'text/plain') {
          // Simple text to docx simulation
          resultBlob = new Blob([await resultBlob.text()], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
          resultName = resultName.replace(/\.txt$/, '.docx');
        }

        const finalBlobUrl = URL.createObjectURL(resultBlob);
        
        if (settings.autoDownload) {
          const link = document.createElement('a');
          link.href = finalBlobUrl;
          link.download = resultName;
          link.click();
        }

        addToHistory({
          name: resultName,
          type: selectedTool,
          originalSize: files.reduce((acc, f) => acc + f.size, 0),
          newSize: resultBlob.size,
          status: 'completed',
          blobUrl: finalBlobUrl,
          blobType: resultBlob.type
        });

        confetti({
          particleCount: 150,
          spread: 70,
          origin: { y: 0.6 },
          colors: ['#2563EB', '#3B82F6', '#60A5FA', '#FFFFFF']
        });
      }

      clearInterval(interval);
      setProgress(100);
      setTimeout(() => {
        setIsProcessing(false);
        setFiles([]);
        setPreviews({});
        setSelectedTool(null);
      }, 500);

    } catch (err: any) {
      console.error('Processing error:', err);
      setIsProcessing(false);
      setError(err.message || "An error occurred while processing your file.");
      addToHistory({
        name: files[0]?.name || 'Unknown file',
        type: selectedTool,
        originalSize: files[0]?.size || 0,
        status: 'failed'
      });
    }
  };

  const handleAiAnalyze = async () => {
    if (files.length === 0) return;
    setIsAiAnalyzing(true);
    setAiAnalysis(null);

    try {
      const file = files[0];
      const prompt = `Analyze this document: ${file.name}. Provide a concise summary, 3 key takeaways, and suggest potential improvements for its structure or content.`;
      
      const ai = getAi();
      const response = await ai.models.generateContent({
        model: "gemini-3-flash-preview",
        contents: prompt,
      });

      setAiAnalysis(response.text);
    } catch (error) {
      console.error('AI Analysis error:', error);
      setAiAnalysis("Sorry, I couldn't analyze the document at this time.");
    } finally {
      setIsAiAnalyzing(false);
    }
  };

  const tools: { id: ToolType; name: string; icon: any; color: string; description: string }[] = [
    { id: 'compress', name: 'Compress', icon: Layers, color: 'bg-blue-600', description: 'Reduce file size without losing quality' },
    { id: 'merge', name: 'Merge', icon: Plus, color: 'bg-blue-600', description: 'Combine multiple PDFs into one' },
    { id: 'split', name: 'Split', icon: Scissors, color: 'bg-blue-600', description: 'Extract pages or split into multiple files' },
    { id: 'ocr', name: 'OCR', icon: FileSearch, color: 'bg-blue-600', description: 'Extract text from scanned documents' },
    { id: 'rearrange', name: 'Rearrange', icon: Move, color: 'bg-blue-600', description: 'Change page order or delete pages' },
    { id: 'repair', name: 'Repair', icon: Wrench, color: 'bg-blue-600', description: 'Fix corrupted or damaged PDF files' },
    { id: 'grayscale', name: 'Grayscale', icon: Type, color: 'bg-blue-600', description: 'Convert colored PDFs to black and white' },
    { id: 'images-to-pdf', name: 'Images to PDF', icon: ImageIcon, color: 'bg-blue-600', description: 'Convert JPG, PNG to professional PDF' },
  ];

  const formatSize = (bytes: number) => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  if (!user && !isAuthLoading) {
    return (
      <div className={cn(
        "min-h-screen flex items-center justify-center p-6",
        settings.theme === 'dark' ? "bg-[#121212]" : "bg-[#F8F9FA]"
      )}>
        <motion.div 
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className={cn(
            "p-8 sm:p-12 rounded-2xl border shadow-xl max-w-md w-full text-center",
            settings.theme === 'dark' ? "bg-[#1E1E1E] border-gray-800" : "bg-white border-[#E0E0E0]"
          )}
        >
          <div className="w-16 h-16 bg-blue-600 rounded-2xl flex items-center justify-center text-white mx-auto mb-6 shadow-lg shadow-blue-500/20">
            <FileText size={32} />
          </div>
          <h1 className={cn("text-2xl font-bold mb-2", settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]")}>
            {authMode === 'login' ? 'Welcome Back' : 'Create Account'}
          </h1>
          <p className={cn("mb-8 text-sm", settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]")}>
            {authMode === 'login' ? 'Sign in to access PDF Compressor Pro' : 'Join our professional PDF management platform'}
          </p>
          
          <form onSubmit={handleEmailAuth} className="space-y-4 mb-6">
            {authMode === 'signup' && (
              <div className="text-left">
                <label className={cn(
                  "text-xs font-bold mb-1 block ml-1",
                  settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
                )}>Full Name</label>
                <input 
                  type="text" 
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="John Doe"
                  className={cn(
                    "w-full px-4 py-3 rounded-xl border text-[#1A1A1A] focus:ring-2 focus:ring-blue-500 outline-none transition-all text-sm",
                    settings.theme === 'dark' ? "border-blue-900/30 bg-blue-900/10 text-white focus:bg-[#121212]" : "border-blue-100 bg-blue-50/30 focus:bg-white"
                  )}
                />
              </div>
            )}
            <div className="text-left">
              <label className={cn(
                "text-xs font-bold mb-1 block ml-1",
                settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
              )}>Email Address</label>
              <input 
                type="email" 
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@company.com"
                className={cn(
                  "w-full px-4 py-3 rounded-xl border text-[#1A1A1A] focus:ring-2 focus:ring-blue-500 outline-none transition-all text-sm",
                  settings.theme === 'dark' ? "border-blue-900/30 bg-blue-900/10 text-white focus:bg-[#121212]" : "border-blue-100 bg-blue-50/30 focus:bg-white"
                )}
              />
            </div>
            <div className="text-left">
              <div className="flex items-center justify-between mb-1 ml-1">
                <label className={cn(
                  "text-xs font-bold block",
                  settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
                )}>Password</label>
                {authMode === 'login' && (
                  <button 
                    type="button"
                    onClick={handleForgotPassword}
                    className="text-[10px] font-bold text-blue-600 hover:underline"
                  >
                    Forgot Password?
                  </button>
                )}
              </div>
              <input 
                type="password" 
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className={cn(
                  "w-full px-4 py-3 rounded-xl border text-[#1A1A1A] focus:ring-2 focus:ring-blue-500 outline-none transition-all text-sm",
                  settings.theme === 'dark' ? "border-blue-900/30 bg-blue-900/10 text-white focus:bg-[#121212]" : "border-blue-100 bg-blue-50/30 focus:bg-white"
                )}
              />
            </div>

            {authError && (
              <div className={cn(
                "p-3 rounded-lg text-xs flex items-center gap-2",
                settings.theme === 'dark' ? "bg-red-900/20 text-red-400" : "bg-red-50 text-red-600"
              )}>
                <AlertCircle size={14} />
                {authError}
              </div>
            )}

            {authSuccess && (
              <div className={cn(
                "p-3 rounded-lg text-xs flex items-center gap-2",
                settings.theme === 'dark' ? "bg-green-900/20 text-green-400" : "bg-green-50 text-green-600"
              )}>
                <Check size={14} />
                {authSuccess}
              </div>
            )}

            <button 
              type="submit"
              disabled={isProcessing}
              className="w-full py-3 bg-blue-600 text-white rounded-xl font-bold hover:bg-blue-700 transition-all flex items-center justify-center gap-2 shadow-lg shadow-blue-500/20 disabled:opacity-50"
            >
              {isProcessing ? <Loader2 className="animate-spin" size={18} /> : (authMode === 'login' ? 'Sign In' : 'Create Account')}
            </button>
          </form>

          <div className="relative mb-6">
            <div className="absolute inset-0 flex items-center">
              <div className={cn(
                "w-full border-t",
                settings.theme === 'dark' ? "border-gray-800" : "border-[#E0E0E0]"
              )}></div>
            </div>
            <div className="relative flex justify-center text-xs uppercase">
              <span className={cn(
                "px-2 font-bold",
                settings.theme === 'dark' ? "bg-[#1E1E1E] text-gray-500" : "bg-white text-[#999999]"
              )}>Or continue with</span>
            </div>
          </div>
          
          <button 
            onClick={handleLogin}
            className={cn(
              "w-full py-3 border rounded-xl font-bold transition-all flex items-center justify-center gap-3 group active:scale-95",
              settings.theme === 'dark' ? "border-gray-700 text-white hover:bg-gray-800 bg-transparent" : "border-[#E0E0E0] text-[#1A1A1A] hover:bg-gray-50 bg-white"
            )}
          >
            <svg width="18" height="18" viewBox="0 0 18 18" xmlns="http://www.w3.org/2000/svg">
              <path d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844c-.209 1.125-.843 2.078-1.796 2.717v2.258h2.908c1.702-1.567 2.684-3.874 2.684-6.615z" fill="#4285F4"/>
              <path d="M9 18c2.43 0 4.467-.806 5.956-2.184l-2.908-2.258c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 009 18z" fill="#34A853"/>
              <path d="M3.964 10.707c-.18-.54-.282-1.117-.282-1.707s.102-1.167.282-1.707V4.961H.957A8.996 8.996 0 000 9c0 1.452.348 2.827.957 4.039l3.007-2.332z" fill="#FBBC05"/>
              <path d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0 5.482 0 2.443 2.041.957 4.961L3.964 7.293C4.672 5.166 6.656 3.58 9 3.58z" fill="#EA4335"/>
            </svg>
            Sign in with Google
          </button>

          <p className={cn(
            "mt-6 text-sm",
            settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
          )}>
            {authMode === 'login' ? "Don't have an account?" : "Already have an account?"}
            <button 
              onClick={() => setAuthMode(authMode === 'login' ? 'signup' : 'login')}
              className="ml-2 text-blue-600 font-bold hover:underline"
            >
              {authMode === 'login' ? 'Sign Up' : 'Login'}
            </button>
          </p>
          
          <div className={cn("mt-8 pt-8 border-t", settings.theme === 'dark' ? "border-gray-800" : "border-[#E0E0E0]")}>
            <div className={cn("flex items-center justify-center gap-4", settings.theme === 'dark' ? "text-gray-500" : "text-[#999999]")}>
              <ShieldCheck size={18} />
              <span className="text-xs font-medium">Secure, local-first processing</span>
            </div>
          </div>
        </motion.div>
      </div>
    );
  }

  return (
    <div className={cn(
      "min-h-screen transition-colors duration-300 font-sans",
      settings.theme === 'dark' ? "bg-[#121212] text-white" : "bg-white text-[#1A1A1A]"
    )}>
      {/* Navigation */}
      <nav className={cn(
        "border-b px-6 py-4 sticky top-0 z-50 transition-colors duration-300",
        settings.theme === 'dark' ? "bg-[#1E1E1E] border-gray-800" : "bg-white border-[#E0E0E0]"
      )}>
        {connectionError && (
          <div className="bg-red-600 text-white text-[10px] py-1 px-4 text-center absolute top-0 left-0 w-full z-[60] font-bold uppercase tracking-widest">
            {connectionError}
          </div>
        )}
        <div className="max-w-7xl mx-auto flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-blue-600 rounded-lg flex items-center justify-center text-white border border-blue-700 shadow-lg shadow-blue-200/50">
              <div className="relative">
                <FileText size={24} />
                <div className="absolute -top-1 -right-1 w-3 h-3 bg-white rounded-full flex items-center justify-center">
                  <Zap size={8} className="text-blue-600" fill="currentColor" />
                </div>
              </div>
            </div>
            <div>
              <h1 className={cn(
                "text-xl font-black tracking-tighter font-display uppercase italic",
                settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
              )}>
                PDF COMPRESSOR <span className="text-blue-600">PRO</span>
              </h1>
            </div>
          </div>
          
          <div className="flex items-center gap-4">
            <div className={cn(
              "flex items-center gap-1 p-1 rounded-lg",
              settings.theme === 'dark' ? "bg-gray-800" : "bg-[#F0F0F0]"
            )}>
              {[
                { id: 'tools', label: 'Tools', icon: Grid },
                { id: 'history', label: 'History', icon: History },
                { id: 'settings', label: 'Settings', icon: Settings }
              ].map(tab => (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id as any)}
                  className={cn(
                    "flex items-center gap-2 px-4 py-2 rounded-md text-sm font-semibold transition-all",
                    activeTab === tab.id 
                      ? (settings.theme === 'dark' ? "bg-[#1E1E1E] text-blue-400 border border-gray-700 shadow-sm" : "bg-white text-blue-600 border border-[#E0E0E0] shadow-sm")
                      : (settings.theme === 'dark' ? "text-gray-400 hover:text-white" : "text-[#666666] hover:text-[#1A1A1A]")
                  )}
                >
                  <tab.icon size={16} />
                  {tab.label}
                </button>
              ))}
            </div>

            <div className={cn(
              "h-8 w-[1px] mx-2 hidden sm:block",
              settings.theme === 'dark' ? "bg-gray-800" : "bg-[#E0E0E0]"
            )}></div>

            <div className="flex items-center gap-2">
              {user ? (
                <div className="flex items-center gap-3">
                  <div className="text-right hidden md:block">
                    <p className={cn(
                      "text-xs font-bold truncate max-w-[120px]",
                      settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
                    )}>{user.displayName}</p>
                    <p className={cn(
                      "text-[10px]",
                      settings.theme === 'dark' ? "text-gray-500" : "text-[#999999]"
                    )}>{user.email}</p>
                  </div>
                  <div className={cn(
                    "w-8 h-8 rounded-full border overflow-hidden",
                    settings.theme === 'dark' ? "bg-gray-800 border-gray-700" : "bg-gray-100 border-[#E0E0E0]"
                  )}>
                    {user.photoURL ? (
                      <img src={user.photoURL} alt="User" className="w-full h-full object-cover" referrerPolicy="no-referrer" />
                    ) : (
                      <div className={cn(
                        "w-full h-full flex items-center justify-center",
                        settings.theme === 'dark' ? "text-gray-400" : "text-gray-400"
                      )}>
                        <UserIcon size={16} />
                      </div>
                    )}
                  </div>
                  <button 
                    onClick={handleLogout}
                    className={cn(
                      "p-2 rounded-lg transition-all",
                      settings.theme === 'dark' ? "text-gray-400 hover:text-red-400 hover:bg-red-900/20" : "text-[#999999] hover:text-red-600 hover:bg-red-50"
                    )}
                    title="Sign Out"
                  >
                    <LogOut size={18} />
                  </button>
                </div>
              ) : (
                <button 
                  onClick={handleLogin}
                  disabled={isAuthLoading}
                  className="px-6 py-2.5 bg-blue-600 text-white rounded-lg text-sm font-bold hover:bg-blue-700 transition-all flex items-center gap-2 shadow-lg shadow-blue-500/20 active:scale-95"
                >
                  {isAuthLoading ? <Loader2 className="animate-spin" size={14} /> : <UserIcon size={14} />}
                  Sign In
                </button>
              )}
            </div>
          </div>
        </div>
      </nav>

      <main className="max-w-7xl mx-auto px-6 py-8">
        <AnimatePresence mode="wait">
          {activeTab === 'tools' && (
            <motion.div
              key="tools"
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -20 }}
              className="space-y-8"
            >
              {/* Hero Section */}
              <div className="mb-12 text-center">
                <h2 className={cn(
                  "text-4xl font-black tracking-tighter mb-4 uppercase italic",
                  settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
                )}>
                  Professional <span className="text-blue-600">PDF</span> Tools
                </h2>
                <p className={cn(
                  "max-w-2xl mx-auto text-lg",
                  settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
                )}>
                  Everything you need to manage your documents in one place. Secure, fast, and professional.
                </p>
              </div>

              {/* Tool Grid */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
                {tools.map(tool => (
                  <button
                    key={tool.id}
                    onClick={() => setSelectedTool(tool.id)}
                    className={cn(
                      "p-8 rounded-2xl border text-left transition-all group relative overflow-hidden shadow-sm hover:shadow-md",
                      selectedTool === tool.id 
                        ? (settings.theme === 'dark' ? "border-blue-600 bg-blue-900/20 ring-2 ring-blue-600/20" : "border-blue-600 bg-blue-50/50 ring-2 ring-blue-600/20")
                        : (settings.theme === 'dark' ? "border-gray-800 bg-[#1E1E1E] hover:border-blue-500" : "border-[#E0E0E0] bg-white hover:border-blue-400")
                    )}
                  >
                    <div className={cn("w-14 h-14 rounded-xl flex items-center justify-center text-white mb-6 shadow-lg", tool.color)}>
                      <tool.icon size={28} />
                    </div>
                    <h3 className={cn(
                      "font-bold text-xl mb-2",
                      settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
                    )}>{tool.name}</h3>
                    <p className={cn(
                      "text-sm leading-relaxed",
                      settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
                    )}>{tool.description}</p>
                    
                    {selectedTool === tool.id ? (
                      <div className="absolute top-4 right-4 text-blue-600">
                        <Check size={24} />
                      </div>
                    ) : (
                      <div className={cn(
                        "absolute top-4 right-4 opacity-0 group-hover:opacity-100 transition-opacity",
                        settings.theme === 'dark' ? "text-gray-700" : "text-[#E0E0E0]"
                      )}>
                        <ArrowRight size={20} />
                      </div>
                    )}
                  </button>
                ))}
              </div>

              {/* Upload Area */}
              {selectedTool && (
                <motion.div
                  initial={{ opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: 1 }}
                  className={cn(
                    "rounded-2xl border p-12 text-center relative overflow-hidden shadow-xl",
                    settings.theme === 'dark' ? "bg-[#1E1E1E] border-gray-800" : "bg-white border-[#E0E0E0]"
                  )}
                >
                  <div className="absolute top-0 left-0 w-full h-2 bg-blue-600"></div>
                  
                  <div {...getRootProps()} className={cn(
                    "cursor-pointer border-2 border-dashed rounded-2xl p-16 transition-all group",
                    settings.theme === 'dark' ? "border-blue-900/30 hover:bg-blue-900/10" : "border-blue-100 hover:bg-blue-50/30"
                  )}>
                    <input {...getInputProps()} />
                    <div className={cn(
                      "w-24 h-24 rounded-full flex items-center justify-center text-blue-600 mx-auto mb-8 group-hover:scale-110 transition-transform shadow-inner",
                      settings.theme === 'dark' ? "bg-blue-900/20" : "bg-blue-50"
                    )}>
                      <Upload size={48} />
                    </div>
                    <h2 className={cn(
                      "text-3xl font-black tracking-tighter mb-4 uppercase italic",
                      settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
                    )}>
                      {isDragActive ? "Drop files here" : `Upload for ${tools.find(t => t.id === selectedTool)?.name}`}
                    </h2>
                    <p className={cn(
                      "mb-8 max-w-md mx-auto text-lg leading-relaxed",
                      settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
                    )}>
                      Drag and drop your PDFs or images here, or click to browse. Your files are processed locally for maximum security.
                    </p>
                    <div className={cn(
                      "flex items-center justify-center gap-8 text-xs font-bold uppercase tracking-widest",
                      settings.theme === 'dark' ? "text-gray-500" : "text-[#999999]"
                    )}>
                      <span className={cn(
                        "flex items-center gap-2 px-4 py-2 rounded-full",
                        settings.theme === 'dark' ? "bg-gray-800" : "bg-[#F0F0F0]"
                      )}><ShieldCheck size={16} className="text-green-600" /> Secure Local</span>
                      <span className={cn(
                        "flex items-center gap-2 px-4 py-2 rounded-full",
                        settings.theme === 'dark' ? "bg-gray-800" : "bg-[#F0F0F0]"
                      )}><Zap size={16} className="text-yellow-600" /> High Speed</span>
                    </div>
                  </div>

                  {error && (
                    <motion.div 
                      initial={{ opacity: 0, y: -10 }}
                      animate={{ opacity: 1, y: 0 }}
                      className={cn(
                        "max-w-2xl mx-auto mt-6 p-4 border rounded-xl flex items-center gap-3 text-sm font-medium",
                        settings.theme === 'dark' ? "bg-red-900/20 border-red-900/30 text-red-400" : "bg-red-50 border-red-100 text-red-600"
                      )}
                    >
                      <AlertCircle size={18} />
                      {error}
                    </motion.div>
                  )}

                  {files.length > 0 && (
                    <div className="mt-8 space-y-8">
                      {/* Page Extraction Loading */}
                      {isExtractingPages && (
                        <div className={cn(
                          "p-12 rounded-xl border text-center",
                          settings.theme === 'dark' ? "bg-blue-900/20 border-blue-900/30" : "bg-blue-50 border-blue-100"
                        )}>
                          <Loader2 className="animate-spin text-blue-600 mx-auto mb-4" size={40} />
                          <h3 className={cn(
                            "font-bold",
                            settings.theme === 'dark' ? "text-blue-400" : "text-blue-600"
                          )}>Extracting Pages...</h3>
                          <p className={cn(
                            "text-sm",
                            settings.theme === 'dark' ? "text-blue-500" : "text-blue-400"
                          )}>Preparing document for rearranging ({progress}%)</p>
                        </div>
                      )}

                      {/* File Previews */}
                      {(selectedTool === 'rearrange' && pdfPages.length > 0) ? (
                        <div className="space-y-4">
                          <div className="flex items-center justify-between">
                            <h3 className={cn(
                              "font-bold text-lg",
                              settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
                            )}>Rearrange Pages</h3>
                            <p className={cn(
                              "text-sm",
                              settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
                            )}>Drag to reorder, click X to remove</p>
                          </div>
                          <div className={cn(
                            "grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-4 p-4 rounded-xl border",
                            settings.theme === 'dark' ? "bg-gray-900 border-gray-800" : "bg-[#F0F0F0] border-[#E0E0E0]"
                          )}>
                            {pdfPages.map((page, index) => (
                              <motion.div 
                                key={page.id}
                                layout
                                className={cn(
                                  "relative group aspect-[3/4] rounded-lg border overflow-hidden shadow-sm cursor-move",
                                  settings.theme === 'dark' ? "bg-[#2A2A2A] border-gray-700" : "bg-white border-[#E0E0E0]"
                                )}
                              >
                                <img src={page.thumbnail} alt={`Page ${index + 1}`} className="w-full h-full object-contain" />
                                <div className="absolute bottom-0 left-0 right-0 bg-black/50 text-white text-[10px] font-bold p-1 text-center">
                                  Page {index + 1}
                                </div>
                                <div className="absolute top-1 right-1 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                  <button 
                                    onClick={() => {
                                      setPdfPages(prev => prev.filter(p => p.id !== page.id));
                                    }}
                                    className={cn(
                                      "p-1 rounded-md shadow-sm text-red-500 transition-colors",
                                      settings.theme === 'dark' ? "bg-gray-800 hover:bg-red-900/30" : "bg-white hover:bg-red-50"
                                    )}
                                  >
                                    <X size={12} />
                                  </button>
                                </div>
                                {/* Drag handles */}
                                <div className="absolute top-1 left-1 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                  <button 
                                    disabled={index === 0}
                                    onClick={() => {
                                      const newPages = [...pdfPages];
                                      [newPages[index], newPages[index - 1]] = [newPages[index - 1], newPages[index]];
                                      setPdfPages(newPages);
                                    }}
                                    className={cn(
                                      "p-1 rounded-md shadow-sm text-blue-600 transition-colors disabled:opacity-30",
                                      settings.theme === 'dark' ? "bg-gray-800 hover:bg-blue-900/30" : "bg-white hover:bg-blue-50"
                                    )}
                                  >
                                    <ArrowRight size={12} className="-rotate-180" />
                                  </button>
                                  <button 
                                    disabled={index === pdfPages.length - 1}
                                    onClick={() => {
                                      const newPages = [...pdfPages];
                                      [newPages[index], newPages[index + 1]] = [newPages[index + 1], newPages[index]];
                                      setPdfPages(newPages);
                                    }}
                                    className={cn(
                                      "p-1 rounded-md shadow-sm text-blue-600 transition-colors disabled:opacity-30",
                                      settings.theme === 'dark' ? "bg-gray-800 hover:bg-blue-900/30" : "bg-white hover:bg-blue-50"
                                    )}
                                  >
                                    <ArrowRight size={12} />
                                  </button>
                                </div>
                              </motion.div>
                            ))}
                          </div>
                        </div>
                      ) : (selectedTool === 'merge' && files.length > 1) ? (
                        <div className="space-y-4">
                          <div className="flex items-center justify-between">
                            <h3 className={cn(
                              "font-bold text-lg",
                              settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
                            )}>Merge Order</h3>
                            <p className={cn(
                              "text-sm",
                              settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
                            )}>Reorder files for merging</p>
                          </div>
                          <div className="grid grid-cols-1 gap-2">
                            {files.map((file, index) => (
                              <motion.div 
                                key={file.name + index}
                                layout
                                className={cn(
                                  "p-4 rounded-lg border flex items-center justify-between group transition-all",
                                  settings.theme === 'dark' ? "bg-[#1E1E1E] border-gray-800 hover:border-blue-500" : "bg-white border-[#E0E0E0] hover:border-blue-400"
                                )}
                              >
                                <div className="flex items-center gap-4">
                                  <div className={cn(
                                    "w-8 h-8 rounded flex items-center justify-center font-bold text-xs",
                                    settings.theme === 'dark' ? "bg-blue-900/20 text-blue-400" : "bg-blue-50 text-blue-600"
                                  )}>
                                    {index + 1}
                                  </div>
                                  <div className="flex items-center gap-3">
                                    {previews[file.name]?.thumbnail ? (
                                      <img src={previews[file.name].thumbnail} alt="thumb" className={cn(
                                        "w-8 h-10 object-contain border",
                                        settings.theme === 'dark' ? "border-gray-800" : "border-gray-100"
                                      )} />
                                    ) : (
                                      <FileText size={20} className="text-blue-300" />
                                    )}
                                    <span className={cn(
                                      "font-bold text-sm truncate max-w-[200px]",
                                      settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
                                    )}>{file.name}</span>
                                    <span className={cn(
                                      "text-xs",
                                      settings.theme === 'dark' ? "text-gray-500" : "text-gray-400"
                                    )}>{formatSize(file.size)}</span>
                                  </div>
                                </div>
                                <div className="flex items-center gap-2">
                                  <button 
                                    disabled={index === 0}
                                    onClick={() => {
                                      const newFiles = [...files];
                                      [newFiles[index], newFiles[index - 1]] = [newFiles[index - 1], newFiles[index]];
                                      setFiles(newFiles);
                                    }}
                                    className={cn(
                                      "p-2 text-blue-600 rounded-lg disabled:opacity-30 transition-colors",
                                      settings.theme === 'dark' ? "hover:bg-blue-900/20" : "hover:bg-blue-50"
                                    )}
                                  >
                                    <ArrowRight size={16} className="-rotate-90" />
                                  </button>
                                  <button 
                                    disabled={index === files.length - 1}
                                    onClick={() => {
                                      const newFiles = [...files];
                                      [newFiles[index], newFiles[index + 1]] = [newFiles[index + 1], newFiles[index]];
                                      setFiles(newFiles);
                                    }}
                                    className={cn(
                                      "p-2 text-blue-600 rounded-lg disabled:opacity-30 transition-colors",
                                      settings.theme === 'dark' ? "hover:bg-blue-900/20" : "hover:bg-blue-50"
                                    )}
                                  >
                                    <ArrowRight size={16} className="rotate-90" />
                                  </button>
                                  <button 
                                    onClick={() => removeFile(index)}
                                    className={cn(
                                      "p-2 text-red-500 rounded-lg transition-colors",
                                      settings.theme === 'dark' ? "hover:bg-red-900/20" : "hover:bg-red-50"
                                    )}
                                  >
                                    <X size={16} />
                                  </button>
                                </div>
                              </motion.div>
                            ))}
                          </div>
                        </div>
                      ) : (
                        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-4">
                          {files.map((file, index) => (
                            <div key={index} className="relative group">
                              <div className={cn(
                                "aspect-[3/4] rounded-lg border overflow-hidden flex flex-col",
                                settings.theme === 'dark' ? "bg-[#2A2A2A] border-gray-700" : "bg-[#F8F9FA] border-[#E0E0E0]"
                              )}>
                                <div className="flex-1 flex items-center justify-center p-2">
                                  {previews[file.name]?.thumbnail ? (
                                    <img src={previews[file.name].thumbnail} alt="preview" className="max-w-full max-h-full object-contain shadow-sm" />
                                  ) : (
                                    <FileText size={32} className={cn(
                                      "text-blue-300",
                                      settings.theme === 'dark' ? "opacity-30" : "opacity-100"
                                    )} />
                                  )}
                                </div>
                                <div className={cn(
                                  "p-2 border-t text-[10px] font-bold truncate",
                                  settings.theme === 'dark' ? "bg-[#1E1E1E] border-gray-700 text-gray-300" : "bg-white border-[#E0E0E0] text-[#1A1A1A]"
                                )}>
                                  {file.name}
                                </div>
                              </div>
                                <div className="absolute top-1 right-1 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                                  <button 
                                    onClick={(e) => { 
                                      e.stopPropagation(); 
                                      const preview = previews[file.name];
                                      if (preview) {
                                        setPreviewData({ url: preview.url, type: preview.type, name: file.name });
                                      }
                                    }}
                                    className={cn(
                                      "p-1 rounded-md shadow-sm text-blue-600 transition-colors",
                                      settings.theme === 'dark' ? "bg-gray-800 hover:bg-blue-900/30" : "bg-white hover:bg-blue-50"
                                    )}
                                  >
                                    <Eye size={12} />
                                  </button>
                                <button 
                                  onClick={(e) => { e.stopPropagation(); removeFile(index); }}
                                  className={cn(
                                    "p-1 rounded-md shadow-sm text-red-500 transition-colors",
                                    settings.theme === 'dark' ? "bg-gray-800 hover:bg-red-900/30" : "bg-white hover:bg-red-50"
                                  )}
                                >
                                  <X size={12} />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Configuration Section */}
                      <div className={cn(
                        "rounded-xl p-6 border text-left grid grid-cols-1 md:grid-cols-3 gap-8",
                        settings.theme === 'dark' ? "bg-[#1E1E1E] border-gray-800" : "bg-[#F8F9FA] border-[#E0E0E0]"
                      )}>
                        {/* Compression Controls */}
                        <div className="space-y-4">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2 text-blue-600 font-bold text-sm">
                              <Layers size={16} />
                              <span>Compression Settings</span>
                            </div>
                            <button 
                              onClick={() => setSettings(prev => ({ ...prev, compressionLevel: prev.compressionLevel === 'none' ? 'medium' : 'none' }))}
                              className={cn(
                                "px-2 py-1 rounded text-[10px] font-bold uppercase tracking-widest border transition-all",
                                settings.compressionLevel === 'none' 
                                  ? "bg-blue-600 text-white border-blue-600" 
                                  : (settings.theme === 'dark' ? "bg-gray-800 text-gray-400 border-gray-700" : "bg-white text-[#666666] border-[#E0E0E0]")
                              )}
                            >
                              None
                            </button>
                          </div>
                          {settings.compressionLevel !== 'none' && (
                            <>
                              <div className="space-y-2">
                                <label className={cn(
                                  "text-xs font-bold uppercase tracking-wider",
                                  settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
                                )}>Target Size (KB)</label>
                                <div className="flex items-center gap-3">
                                  <input 
                                    type="range" 
                                    min="20" 
                                    max="2000" 
                                    step="10"
                                    value={targetSize}
                                    onChange={(e) => setTargetSize(parseInt(e.target.value))}
                                    className={cn(
                                      "flex-1 h-1 rounded-lg appearance-none cursor-pointer accent-blue-600",
                                      settings.theme === 'dark' ? "bg-blue-900" : "bg-blue-200"
                                    )}
                                  />
                                  <span className="text-sm font-bold text-blue-600 w-16">{targetSize} KB</span>
                                </div>
                              </div>
                              <div className="flex items-center justify-between text-xs">
                                <span className={cn(
                                  "font-medium",
                                  settings.theme === 'dark' ? "text-gray-500" : "text-[#999999]"
                                )}>Original: {formatSize(files.reduce((acc, f) => acc + f.size, 0))}</span>
                                <span className="text-blue-600 font-bold">Target: {targetSize} KB</span>
                              </div>
                            </>
                          )}
                          {settings.compressionLevel === 'none' && (
                            <div className={cn(
                              "p-4 border rounded-lg text-xs font-medium italic",
                              settings.theme === 'dark' ? "bg-blue-900/10 border-blue-900/20 text-blue-400" : "bg-blue-50 border-blue-100 text-blue-600"
                            )}>
                              Compression is disabled. The original file will be processed.
                            </div>
                          )}
                        </div>

                        {/* Tool Specific Controls */}
                        <div className="space-y-4">
                          <div className="flex items-center gap-2 text-blue-600 font-bold text-sm uppercase tracking-widest">
                            <Wrench size={16} />
                            <span>Tool Options</span>
                          </div>
                          
                          {selectedTool === 'split' && (
                            <div className="space-y-2">
                              <label className={cn(
                                "text-xs font-bold uppercase tracking-wider",
                                settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
                              )}>Page Range (e.g. 1-3, 5)</label>
                              <input 
                                type="text"
                                value={splitRange}
                                onChange={(e) => setSplitRange(e.target.value)}
                                className={cn(
                                  "w-full px-4 py-2 rounded-lg border text-sm font-bold outline-none focus:ring-2 focus:ring-blue-600 transition-all",
                                  settings.theme === 'dark' ? "border-blue-900/30 bg-blue-900/10 text-white focus:bg-[#1E1E1E]" : "border-blue-100 bg-blue-50/30 text-[#1A1A1A] focus:bg-white"
                                )}
                                placeholder="1-5, 8, 11-15"
                              />
                            </div>
                          )}

                          {selectedTool === 'ocr' && (
                            <div className="space-y-2">
                              <label className={cn(
                                "text-xs font-bold uppercase tracking-wider",
                                settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
                              )}>Output Format</label>
                              <div className="grid grid-cols-2 gap-2">
                                {['txt', 'docx', 'pdf'].map(f => (
                                  <button
                                    key={f}
                                    onClick={() => setOutputFormat(f as any)}
                                    className={cn(
                                      "px-3 py-2 rounded-lg text-[10px] font-bold uppercase tracking-widest border transition-all",
                                      outputFormat === f 
                                        ? "bg-blue-600 text-white border-blue-600 shadow-sm" 
                                        : (settings.theme === 'dark' ? "bg-gray-800 text-gray-400 border-gray-700 hover:border-blue-500" : "bg-white text-[#666666] border-[#E0E0E0] hover:border-blue-300")
                                    )}
                                  >
                                    {f}
                                  </button>
                                ))}
                              </div>
                            </div>
                          )}

                          {selectedTool !== 'split' && selectedTool !== 'ocr' && (
                            <div className={cn(
                              "p-4 border rounded-lg text-xs font-medium italic",
                              settings.theme === 'dark' ? "bg-gray-800/50 border-gray-700 text-gray-500" : "bg-gray-50 border-gray-100 text-gray-500"
                            )}>
                              No additional options for this tool.
                            </div>
                          )}
                        </div>

                        {/* OCR / Language Controls */}
                        <div className="space-y-4">
                          <div className="flex items-center gap-2 text-blue-600 font-bold text-sm">
                            <Languages size={16} />
                            <span>Language & Processing</span>
                          </div>
                          <div className="space-y-2">
                            <label className={cn(
                              "text-xs font-bold uppercase tracking-wider",
                              settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
                            )}>OCR Language</label>
                            <select 
                              value={settings.ocrLanguage}
                              onChange={(e) => setSettings(prev => ({ ...prev, ocrLanguage: e.target.value }))}
                              className={cn(
                                "w-full px-4 py-2 rounded-lg border text-sm font-bold outline-none focus:ring-2 focus:ring-blue-600 transition-all",
                                settings.theme === 'dark' ? "border-gray-700 bg-[#2A2A2A] text-white" : "border-[#E0E0E0] bg-white text-[#1A1A1A]"
                              )}
                            >
                              <option value="eng">English</option>
                              <option value="spa">Spanish</option>
                              <option value="fra">French</option>
                              <option value="deu">German</option>
                            </select>
                          </div>
                        </div>
                      </div>
                      
                      <div className="flex items-center justify-center gap-4 pt-4">
                        <button 
                          onClick={clearFiles}
                          className={cn(
                            "px-6 py-3 rounded-lg border font-bold transition-all",
                            settings.theme === 'dark' ? "border-gray-700 text-gray-400 hover:bg-gray-800" : "border-[#E0E0E0] text-[#666666] hover:bg-[#F5F5F5]"
                          )}
                        >
                          Clear All
                        </button>
                        <button 
                          onClick={handleProcess}
                          disabled={isProcessing}
                          className={cn(
                            "px-10 py-3 rounded-lg bg-blue-600 text-white font-bold hover:bg-blue-700 transition-all shadow-lg flex items-center gap-2 disabled:opacity-50",
                            settings.theme === 'dark' ? "shadow-blue-900/20" : "shadow-blue-200"
                          )}
                        >
                          {isProcessing ? <Loader2 className="animate-spin" size={20} /> : <Zap size={20} />}
                          Preview & Proceed
                        </button>
                      </div>

                      {/* AI Assistant Section */}
                      <div className={cn(
                        "mt-8 pt-8 border-t",
                        settings.theme === 'dark' ? "border-gray-800" : "border-[#E0E0E0]"
                      )}>
                        <div className={cn(
                          "rounded-xl p-6 border text-left relative overflow-hidden",
                          settings.theme === 'dark' ? "bg-[#1E1E1E] border-gray-800" : "bg-white border-[#E0E0E0]"
                        )}>
                          <div className="relative z-10">
                            <div className="flex items-center gap-3 mb-4">
                              <div className={cn(
                                "w-10 h-10 rounded-lg flex items-center justify-center text-blue-600 border",
                                settings.theme === 'dark' ? "bg-blue-900/20 border-blue-900/30" : "bg-blue-50 border-blue-100"
                              )}>
                                <Sparkles size={20} />
                              </div>
                              <div>
                                <h3 className={cn(
                                  "font-bold text-lg",
                                  settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
                                )}>AI Document Assistant</h3>
                                <p className={cn(
                                  "text-xs font-medium",
                                  settings.theme === 'dark' ? "text-gray-500" : "text-[#666666]"
                                )}>Powered by Gemini Pro</p>
                              </div>
                            </div>
                            
                            <div className="space-y-4">
                              <button 
                                onClick={handleAiAnalyze}
                                disabled={isAiAnalyzing || files.length === 0}
                                className="px-6 py-2 bg-blue-600 text-white rounded-lg text-sm font-bold hover:bg-blue-700 transition-all flex items-center gap-2 disabled:opacity-50"
                              >
                                {isAiAnalyzing ? <Loader2 className="animate-spin" size={16} /> : <Zap size={16} />}
                                Analyze Document
                              </button>
                              
                              {aiAnalysis && (
                                <motion.div 
                                  initial={{ opacity: 0, height: 0 }}
                                  animate={{ opacity: 1, height: 'auto' }}
                                  className={cn(
                                    "border rounded-lg p-4 text-sm leading-relaxed max-h-[200px] overflow-y-auto custom-scrollbar",
                                    settings.theme === 'dark' ? "bg-gray-900 border-gray-800 text-gray-300" : "bg-[#F8F9FA] border-[#E0E0E0] text-[#1A1A1A]"
                                  )}
                                >
                                  {aiAnalysis}
                                </motion.div>
                              )}
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {isProcessing && (
                    <div className={cn(
                      "absolute inset-0 backdrop-blur-sm flex flex-col items-center justify-center z-20",
                      settings.theme === 'dark' ? "bg-black/80" : "bg-white/90"
                    )}>
                      <div className={cn(
                        "w-64 h-2 rounded-full overflow-hidden mb-4",
                        settings.theme === 'dark' ? "bg-gray-800" : "bg-[#F0F0F0]"
                      )}>
                        <motion.div 
                          className="h-full bg-blue-600"
                          initial={{ width: 0 }}
                          animate={{ width: `${progress}%` }}
                        />
                      </div>
                      <p className="text-lg font-bold text-blue-600 animate-pulse">Processing your files... {progress}%</p>
                    </div>
                  )}
                </motion.div>
              )}
            </motion.div>
          )}

          {activeTab === 'history' && (
            <motion.div
              key="history"
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -20 }}
              className="space-y-6"
            >
              {/* History Header */}
              <div className="mb-12 text-center">
                <h2 className={cn(
                  "text-4xl font-black tracking-tighter mb-4 uppercase italic",
                  settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
                )}>
                  Processing <span className="text-blue-600">History</span>
                </h2>
                <p className={cn(
                  "max-w-2xl mx-auto text-lg",
                  settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
                )}>
                  Review and download your previously processed documents. Securely stored and easily accessible.
                </p>
              </div>

              <div className="flex items-center justify-between mb-8">
                <div className="flex items-center gap-3">
                  <div className={cn(
                    "w-10 h-10 rounded-lg flex items-center justify-center text-blue-600",
                    settings.theme === 'dark' ? "bg-blue-900/20" : "bg-blue-50"
                  )}>
                    <History size={20} />
                  </div>
                  <div>
                    <h3 className={cn(
                      "font-bold text-xl",
                      settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
                    )}>Recent Activity</h3>
                    <p className={cn(
                      "text-xs uppercase tracking-widest font-bold",
                      settings.theme === 'dark' ? "text-gray-500" : "text-[#999999]"
                    )}>Your document log</p>
                  </div>
                </div>
                <button 
                  onClick={() => setHistory([])}
                  className={cn(
                    "flex items-center gap-2 text-red-500 font-bold text-sm px-4 py-2 rounded-lg transition-all",
                    settings.theme === 'dark' ? "hover:bg-red-900/20" : "hover:bg-red-50"
                  )}
                >
                  <Trash2 size={16} />
                  Clear All
                </button>
              </div>

              {history.length === 0 ? (
                <div className={cn(
                  "text-center py-24 rounded-2xl border shadow-sm",
                  settings.theme === 'dark' ? "bg-[#1E1E1E] border-gray-800" : "bg-white border-[#E0E0E0]"
                )}>
                  <div className={cn(
                    "w-24 h-24 rounded-full flex items-center justify-center text-[#999999] mx-auto mb-6 shadow-inner",
                    settings.theme === 'dark' ? "bg-gray-800" : "bg-[#F8F9FA]"
                  )}>
                    <History size={48} />
                  </div>
                  <h3 className={cn(
                    "text-2xl font-black tracking-tighter uppercase italic mb-2",
                    settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
                  )}>No history yet</h3>
                  <p className={cn(
                    "max-w-xs mx-auto",
                    settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
                  )}>Processed files will appear here once you start using the tools.</p>
                </div>
              ) : (
                <div className="grid gap-6">
                  {history.map(item => (
                    <div key={item.id} className={cn(
                      "p-8 rounded-2xl border flex items-center justify-between group transition-all shadow-sm hover:shadow-md",
                      settings.theme === 'dark' ? "bg-[#1E1E1E] border-gray-800 hover:border-blue-500" : "bg-white border-[#E0E0E0] hover:border-blue-400"
                    )}>
                      <div className="flex items-center gap-8">
                        <div className={cn(
                          "w-16 h-16 rounded-xl flex items-center justify-center text-white shadow-lg",
                          tools.find(t => t.id === item.type)?.color || 'bg-blue-600'
                        )}>
                          {React.createElement(tools.find(t => t.id === item.type)?.icon || FileText, { size: 32 })}
                        </div>
                        <div>
                          <h4 className={cn(
                            "font-bold text-xl mb-2",
                            settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
                          )}>{item.name}</h4>
                          <div className={cn(
                            "flex items-center gap-6 text-xs font-bold uppercase tracking-widest",
                            settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
                          )}>
                            <span className={cn(
                              "flex items-center gap-2 px-3 py-1 rounded-full",
                              settings.theme === 'dark' ? "bg-gray-800" : "bg-[#F0F0F0]"
                            )}><Clock size={14} className="text-blue-600" /> {new Date(item.timestamp).toLocaleString()}</span>
                            <span className={cn(
                              "flex items-center gap-2 px-3 py-1 rounded-full",
                              settings.theme === 'dark' ? "bg-gray-800" : "bg-[#F0F0F0]"
                            )}><HardDrive size={14} className="text-blue-600" /> {formatSize(item.originalSize)}</span>
                            {item.newSize && (
                              <span className={cn(
                                "px-3 py-1 rounded-full",
                                settings.theme === 'dark' ? "text-blue-400 bg-blue-900/20" : "text-blue-600 bg-blue-50"
                              )}>→ {formatSize(item.newSize)}</span>
                            )}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-center gap-4">
                        <span className={cn(
                          "px-4 py-2 rounded-full text-[10px] font-black uppercase tracking-widest shadow-sm",
                          item.status === 'completed' ? "bg-blue-600 text-white" : (settings.theme === 'dark' ? "bg-gray-800 text-gray-400" : "bg-gray-200 text-gray-600")
                        )}>
                          {item.status}
                        </span>
                        {item.status === 'completed' && item.blobUrl && (
                          <>
                            <button 
                              onClick={() => {
                                if (item.blobUrl) {
                                  setPreviewData({ 
                                    url: item.blobUrl, 
                                    type: item.blobType?.includes('image') ? 'image' : 'pdf', 
                                    name: item.name 
                                  });
                                }
                              }}
                              className={cn(
                                "p-2 transition-all rounded-lg",
                                settings.theme === 'dark' ? "text-gray-500 hover:text-blue-400 hover:bg-blue-900/20" : "text-[#999999] hover:text-blue-600 hover:bg-blue-50"
                              )}
                              title="Preview"
                            >
                              <Eye size={20} />
                            </button>
                            <button 
                              onClick={() => {
                                if (item.blobUrl) {
                                  const link = document.createElement('a');
                                  link.href = item.blobUrl;
                                  link.download = item.name;
                                  link.click();
                                }
                              }}
                              className={cn(
                                "p-2 transition-all rounded-lg",
                                settings.theme === 'dark' ? "text-gray-500 hover:text-blue-400 hover:bg-blue-900/20" : "text-[#999999] hover:text-blue-600 hover:bg-blue-50"
                              )}
                              title="Download"
                            >
                              <Download size={20} />
                            </button>
                          </>
                        )}
                        <button 
                          onClick={() => deleteFromHistory(item.id)}
                          className={cn(
                            "p-2 transition-all rounded-lg",
                            settings.theme === 'dark' ? "text-gray-500 hover:text-red-400 hover:bg-red-900/20" : "text-[#999999] hover:text-red-600 hover:bg-red-50"
                          )}
                          title="Delete"
                        >
                          <Trash2 size={20} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </motion.div>
          )}

          {activeTab === 'settings' && (
            <motion.div
              key="settings"
              initial={{ opacity: 0, y: 20 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -20 }}
              className="max-w-2xl mx-auto space-y-8"
            >
              <div className="mb-12 text-center">
                <h2 className={cn(
                  "text-4xl font-black tracking-tighter mb-4 uppercase italic",
                  settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
                )}>
                  App <span className="text-blue-600">Settings</span>
                </h2>
                <p className={cn(
                  "max-w-2xl mx-auto text-lg",
                  settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
                )}>
                  Customize your experience and manage your preferences.
                </p>
              </div>
              
              <div className={cn(
                "rounded-2xl border shadow-sm divide-y",
                settings.theme === 'dark' ? "bg-[#1E1E1E] border-gray-800 divide-gray-800" : "bg-white border-[#E0E0E0] divide-[#F0F0F0]"
              )}>
                <div className="p-8">
                  <div className="flex items-center justify-between mb-8">
                    <div>
                      <h3 className={cn(
                        "font-bold text-xl mb-1",
                        settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
                      )}>Interface Theme</h3>
                      <p className={cn(
                        "text-sm",
                        settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
                      )}>Choose your preferred visual style</p>
                    </div>
                    <div className={cn(
                      "flex p-1 rounded-xl",
                      settings.theme === 'dark' ? "bg-gray-800" : "bg-[#F0F0F0]"
                    )}>
                      {['light', 'dark'].map(t => (
                        <button
                          key={t}
                          onClick={() => setSettings(prev => ({ ...prev, theme: t as any }))}
                          className={cn(
                            "px-6 py-2 rounded-lg text-xs font-black uppercase tracking-widest transition-all",
                            settings.theme === t 
                              ? (settings.theme === 'dark' ? "bg-gray-700 text-blue-400 border border-gray-600 shadow-sm" : "bg-white text-blue-600 border border-[#E0E0E0] shadow-sm")
                              : (settings.theme === 'dark' ? "text-gray-400 hover:text-white" : "text-[#666666] hover:text-[#1A1A1A]")
                          )}
                        >
                          {t}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between mb-8">
                    <div>
                      <h3 className={cn(
                        "font-bold text-xl mb-1",
                        settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
                      )}>Performance Mode</h3>
                      <p className={cn(
                        "text-sm",
                        settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
                      )}>Disable heavy animations for better speed</p>
                    </div>
                    <button 
                      onClick={() => setSettings(prev => ({ ...prev, performanceMode: !prev.performanceMode }))}
                      className={cn(
                        "w-14 h-7 rounded-full transition-all relative p-1",
                        settings.performanceMode ? "bg-blue-600" : (settings.theme === 'dark' ? "bg-gray-800" : "bg-[#E0E0E0]")
                      )}
                    >
                      <motion.div 
                        className="w-5 h-5 bg-white rounded-full shadow-md"
                        animate={{ x: settings.performanceMode ? 28 : 0 }}
                      />
                    </button>
                  </div>

                  <div className="flex items-center justify-between mb-8">
                    <div>
                      <h3 className={cn(
                        "font-bold text-xl mb-1",
                        settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
                      )}>Compression Level</h3>
                      <p className={cn(
                        "text-sm",
                        settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
                      )}>Choose between file size and quality</p>
                    </div>
                    <div className={cn(
                      "flex p-1 rounded-xl",
                      settings.theme === 'dark' ? "bg-gray-800" : "bg-[#F0F0F0]"
                    )}>
                      {['none', 'low', 'medium', 'high'].map(level => (
                        <button
                          key={level}
                          onClick={() => setSettings(prev => ({ ...prev, compressionLevel: level as any }))}
                          className={cn(
                            "px-4 py-2 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all",
                            settings.compressionLevel === level 
                              ? (settings.theme === 'dark' ? "bg-gray-700 text-blue-400 border border-gray-600 shadow-sm" : "bg-white text-blue-600 border border-[#E0E0E0] shadow-sm")
                              : (settings.theme === 'dark' ? "text-gray-400 hover:text-white" : "text-[#666666] hover:text-[#1A1A1A]")
                          )}
                        >
                          {level}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-between mb-8">
                    <div>
                      <h3 className={cn(
                        "font-bold text-xl mb-1",
                        settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
                      )}>OCR Language</h3>
                      <p className={cn(
                        "text-sm",
                        settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
                      )}>Language for text extraction</p>
                    </div>
                    <select 
                      value={settings.ocrLanguage}
                      onChange={(e) => setSettings(prev => ({ ...prev, ocrLanguage: e.target.value }))}
                      className={cn(
                        "px-4 py-2 rounded-xl border text-sm font-bold outline-none focus:ring-2 focus:ring-blue-600 transition-all",
                        settings.theme === 'dark' ? "border-gray-700 bg-[#2A2A2A] text-white" : "border-[#E0E0E0] bg-[#F8F9FA] text-[#1A1A1A]"
                      )}
                    >
                      <option value="eng">English</option>
                      <option value="spa">Spanish</option>
                      <option value="fra">French</option>
                      <option value="deu">German</option>
                    </select>
                  </div>

                  <div className="flex items-center justify-between mb-8">
                    <div>
                      <h3 className={cn(
                        "font-bold text-xl mb-1",
                        settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
                      )}>Auto Download</h3>
                      <p className={cn(
                        "text-sm",
                        settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
                      )}>Automatically download processed files</p>
                    </div>
                    <button 
                      onClick={() => setSettings(prev => ({ ...prev, autoDownload: !prev.autoDownload }))}
                      className={cn(
                        "w-14 h-7 rounded-full transition-all relative p-1",
                        settings.autoDownload ? "bg-blue-600" : (settings.theme === 'dark' ? "bg-gray-800" : "bg-[#E0E0E0]")
                      )}
                    >
                      <motion.div 
                        className="w-5 h-5 bg-white rounded-full shadow-md"
                        animate={{ x: settings.autoDownload ? 28 : 0 }}
                      />
                    </button>
                  </div>
                </div>

                <div className={cn(
                  "p-8",
                  settings.theme === 'dark' ? "bg-gray-900/50" : "bg-[#F8F9FA]"
                )}>
                  <div className={cn(
                    "flex items-center gap-4",
                    settings.theme === 'dark' ? "text-gray-400" : "text-[#666666]"
                  )}>
                    <ShieldCheck size={24} className="text-blue-600" />
                    <div>
                      <h4 className={cn(
                        "font-bold text-sm",
                        settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
                      )}>Local Processing Enabled</h4>
                      <p className="text-xs">Your files never leave your browser. Processing is 100% secure.</p>
                    </div>
                  </div>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </main>

      {/* Preview Modal */}
      <AnimatePresence>
        {previewData && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/80 backdrop-blur-sm z-[100] flex items-center justify-center p-4"
            onClick={() => setPreviewData(null)}
          >
            <motion.div 
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              className={cn(
                "rounded-xl w-full max-w-4xl h-[80vh] overflow-hidden flex flex-col",
                settings.theme === 'dark' ? "bg-[#1E1E1E]" : "bg-white"
              )}
              onClick={e => e.stopPropagation()}
            >
              <div className={cn(
                "p-4 border-b flex items-center justify-between",
                settings.theme === 'dark' ? "border-gray-800" : "border-[#E0E0E0]"
              )}>
                <h3 className={cn(
                  "font-bold truncate",
                  settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
                )}>{previewData.name}</h3>
                <button onClick={() => setPreviewData(null)} className={cn(
                  "p-2 rounded-lg transition-colors",
                  settings.theme === 'dark' ? "text-gray-400 hover:bg-gray-800" : "text-[#666666] hover:bg-[#F8F9FA]"
                )}>
                  <X size={20} />
                </button>
              </div>
              <div className={cn(
                "flex-1 overflow-auto p-4 flex items-center justify-center",
                settings.theme === 'dark' ? "bg-gray-900" : "bg-[#F8F9FA]"
              )}>
                {previewData.type === 'image' ? (
                  <img src={previewData.url} alt="preview" className="max-w-full max-h-full object-contain" />
                ) : (
                  <iframe src={previewData.url} className="w-full h-full border-none rounded-lg" title="PDF Preview" />
                )}
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {policyView && (
          <motion.div 
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/80 backdrop-blur-sm z-[100] flex items-center justify-center p-4"
            onClick={() => setPolicyView(null)}
          >
            <motion.div 
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              className={cn(
                "rounded-xl w-full max-w-2xl h-[70vh] overflow-hidden flex flex-col",
                settings.theme === 'dark' ? "bg-[#1E1E1E]" : "bg-white"
              )}
              onClick={e => e.stopPropagation()}
            >
              <div className={cn(
                "p-6 border-b flex items-center justify-between",
                settings.theme === 'dark' ? "border-gray-800" : "border-[#E0E0E0]"
              )}>
                <h3 className={cn(
                  "text-2xl font-black uppercase italic tracking-tighter",
                  settings.theme === 'dark' ? "text-white" : "text-[#1A1A1A]"
                )}>
                  {policyView === 'privacy' ? 'Privacy Policy' : 'Terms of Service'}
                </h3>
                <button onClick={() => setPolicyView(null)} className={cn(
                  "p-2 rounded-lg transition-colors",
                  settings.theme === 'dark' ? "text-gray-400 hover:bg-gray-800" : "text-[#666666] hover:bg-[#F8F9FA]"
                )}>
                  <X size={24} />
                </button>
              </div>
              <div className={cn(
                "flex-1 overflow-auto p-8 prose prose-sm max-w-none",
                settings.theme === 'dark' ? "prose-invert text-gray-400" : "text-[#444444]"
              )}>
                {policyView === 'privacy' ? (
                  <div className="space-y-6">
                    <section>
                      <h4 className="text-lg font-bold text-blue-600 uppercase tracking-widest mb-2">Introduction</h4>
                      <p>Welcome to PDF Pro Optimizer. We are committed to protecting your personal information and your right to privacy. This policy explains how we handle your data.</p>
                    </section>
                    <section>
                      <h4 className="text-lg font-bold text-blue-600 uppercase tracking-widest mb-2">Local Processing</h4>
                      <p className="font-bold">CRITICAL: Your files never leave your browser.</p>
                      <p>All PDF and image processing (compression, merging, splitting, OCR) is performed locally on your device using client-side JavaScript. We do not upload, store, or see your documents.</p>
                    </section>
                    <section>
                      <h4 className="text-lg font-bold text-blue-600 uppercase tracking-widest mb-2">Data Collection</h4>
                      <p>We use Google Analytics to collect anonymous usage data (e.g., which tools are popular) to improve our service. This data does not include your personal files or sensitive information.</p>
                    </section>
                    <section>
                      <h4 className="text-lg font-bold text-blue-600 uppercase tracking-widest mb-2">Contact</h4>
                      <p>If you have questions, contact us at: <span className="text-blue-500">jdharshinijdharshini2@gmail.com</span></p>
                    </section>
                  </div>
                ) : (
                  <div className="space-y-6">
                    <section>
                      <h4 className="text-lg font-bold text-blue-600 uppercase tracking-widest mb-2">Agreement to Terms</h4>
                      <p>By accessing PDF Pro Optimizer, you agree to be bound by these terms. If you do not agree, please do not use the service.</p>
                    </section>
                    <section>
                      <h4 className="text-lg font-bold text-blue-600 uppercase tracking-widest mb-2">Use of Service</h4>
                      <p>This tool is provided for free for both personal and commercial use. You are responsible for the content of the files you process.</p>
                    </section>
                    <section>
                      <h4 className="text-lg font-bold text-blue-600 uppercase tracking-widest mb-2">Limitation of Liability</h4>
                      <p>PDF Pro Optimizer is provided "as is" without any warranties. We are not liable for any data loss, file corruption, or damages resulting from the use of our tools.</p>
                    </section>
                    <section>
                      <h4 className="text-lg font-bold text-blue-600 uppercase tracking-widest mb-2">Intellectual Property</h4>
                      <p>You retain full ownership of all files you process. We claim no rights to your data.</p>
                    </section>
                  </div>
                )}
              </div>
              <div className={cn(
                "p-6 border-t text-center",
                settings.theme === 'dark' ? "border-gray-800" : "border-[#E0E0E0]"
              )}>
                <button 
                  onClick={() => setPolicyView(null)}
                  className="px-8 py-3 bg-blue-600 text-white rounded-xl font-bold hover:bg-blue-700 transition-all shadow-lg shadow-blue-600/20"
                >
                  I Understand
                </button>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>

      <footer className={cn(
        "max-w-7xl mx-auto px-6 py-12 border-t mt-12 text-center",
        settings.theme === 'dark' ? "border-gray-800" : "border-[#E0E0E0]"
      )}>
        <div className={cn(
          "flex items-center justify-center gap-2 mb-4",
          settings.theme === 'dark' ? "text-gray-500" : "text-[#999999]"
        )}>
          <FileText size={16} />
          <span className="text-xs font-bold uppercase tracking-widest">PDF Compressor Pro v2.5</span>
        </div>
        <p className={cn(
          "text-xs mb-6",
          settings.theme === 'dark' ? "text-gray-600" : "text-[#999999]"
        )}>© 2026 PDF Compressor Pro. All rights reserved. Built with privacy in mind.</p>
        
        <div className="flex items-center justify-center gap-8 text-[10px] font-black uppercase tracking-[0.2em]">
          <button 
            onClick={() => setPolicyView('privacy')}
            className={cn(
              "transition-colors hover:text-blue-600",
              settings.theme === 'dark' ? "text-gray-500" : "text-[#666666]"
            )}
          >
            Privacy Policy
          </button>
          <button 
            onClick={() => setPolicyView('terms')}
            className={cn(
              "transition-colors hover:text-blue-600",
              settings.theme === 'dark' ? "text-gray-500" : "text-[#666666]"
            )}
          >
            Terms of Service
          </button>
          <a 
            href="mailto:jdharshinijdharshini2@gmail.com"
            className={cn(
              "transition-colors hover:text-blue-600",
              settings.theme === 'dark' ? "text-gray-500" : "text-[#666666]"
            )}
          >
            Support
          </a>
        </div>
      </footer>
    </div>
  );
}
