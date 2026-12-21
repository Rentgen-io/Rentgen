import { createSlice, PayloadAction } from '@reduxjs/toolkit';
import { HttpResponse } from 'shared/types/http';
import { AiTestsOverview, AiUsage, TestOptions, TestResult, TestResults } from 'shared/types/testing';

interface TestState extends TestResults {
  aiRunStartedAt?: number;
  compareResponse: HttpResponse | null;
  currentTest: number;
  isAiTestsRunning: boolean;
  isComparing: boolean;
  isDataDrivenRunning: boolean;
  isLargePayloadTestRunning: boolean;
  isLoadTestRunning: boolean;
  isPerformanceRunning: boolean;
  isSecurityRunning: boolean;
  loadProgress: number;
  results: Record<string, TestResults>;
  resultsToCompare: TestResults[];
  runningAiTests: {
    [name: string]: boolean;
  };
}

const initialState: TestState = {
  aiOverview: null,
  aiRunStartedAt: undefined,
  aiTests: [],
  aiUsage: null,
  compareResponse: null,
  count: 0,
  crudTests: [],
  currentTest: 0,
  dataDrivenTests: [],
  isAiTestsRunning: false,
  isComparing: false,
  isDataDrivenRunning: false,
  isLargePayloadTestRunning: false,
  isLoadTestRunning: false,
  isPerformanceRunning: false,
  isSecurityRunning: false,
  loadProgress: 0,
  performanceTests: [],
  results: {},
  resultsToCompare: [],
  runningAiTests: {},
  securityTests: [],
  testOptions: null,
  timestamp: null,
};

export const testsSlice = createSlice({
  name: 'tests',
  initialState,
  reducers: {
    clearRequestResults: (state, action: PayloadAction<string>) => {
      delete state.results[action.payload];
    },
    addAiTestResults: (
      state,
      action: PayloadAction<{
        overview: AiTestsOverview | null;
        requestId: string;
        results: TestResult[];
        usage: AiUsage | null;
      }>,
    ) => {
      const results = state.results[action.payload.requestId];
      if (!results) return;

      results.aiOverview = action.payload.overview;
      results.aiTests = action.payload.results;
      results.aiUsage = action.payload.usage;
    },
    addResults: (state, action: PayloadAction<{ requestId: string; results: TestResults }>) => {
      state.results[action.payload.requestId] = action.payload.results;
    },
    addResultToCompare: (state, action: PayloadAction<TestResults>) => {
      state.resultsToCompare.push(action.payload);
      state.isComparing = state.resultsToCompare.length >= 2;
    },
    cancelAllTests: (state) => {
      state.isDataDrivenRunning = false;
      state.isPerformanceRunning = false;
      state.isSecurityRunning = false;
    },
    clearResultsToCompare: (state) => {
      state.compareResponse = null;
      state.isComparing = false;
      state.resultsToCompare = [];
    },
    incrementCurrentTest: (state) => {
      state.currentTest += 1;
    },
    resetTests: (state) => {
      state.aiOverview = null;
      state.aiRunStartedAt = undefined;
      state.aiTests = [];
      state.aiUsage = null;
      state.count = 0;
      state.crudTests = [];
      state.currentTest = 0;
      state.dataDrivenTests = [];
      state.isAiTestsRunning = false;
      state.isDataDrivenRunning = false;
      state.isLargePayloadTestRunning = false;
      state.isLoadTestRunning = false;
      state.isPerformanceRunning = false;
      state.isSecurityRunning = false;
      state.loadProgress = 0;
      state.performanceTests = [];
      state.runningAiTests = {};
      state.securityTests = [];
      state.testOptions = null;
      state.timestamp = null;
    },
    setAiRunning: (state, action: PayloadAction<boolean>) => {
      state.aiRunStartedAt = action.payload ? Date.now() : undefined;
    },
    setAiTests: (
      state,
      action: PayloadAction<{
        overview: AiTestsOverview | null;
        results: TestResult[];
        usage: AiUsage | null;
      }>,
    ) => {
      state.aiOverview = action.payload.overview;
      state.aiTests = action.payload.results;
      state.aiUsage = action.payload.usage;
    },
    setAiTestsRunning: (state, action: PayloadAction<boolean>) => {
      state.isAiTestsRunning = action.payload;
    },
    setCompareResponse: (state, action: PayloadAction<HttpResponse | null>) => {
      state.compareResponse = action.payload;
    },
    setCount: (state, action: PayloadAction<number>) => {
      state.count = action.payload;
    },
    setCrudTests: (state, action: PayloadAction<TestResult[]>) => {
      state.crudTests = action.payload;
    },
    setCurrentTest: (state, action: PayloadAction<number>) => {
      state.currentTest = action.payload;
    },
    setDataDrivenRunning: (state, action: PayloadAction<boolean>) => {
      state.isDataDrivenRunning = action.payload;
    },
    setDataDrivenTests: (state, action: PayloadAction<TestResult[]>) => {
      state.dataDrivenTests = action.payload;
    },
    setLargePayloadTestRunning: (state, action: PayloadAction<boolean>) => {
      state.isLargePayloadTestRunning = action.payload;
    },
    setLoadProgress: (state, action: PayloadAction<number>) => {
      state.loadProgress = action.payload;
    },
    setLoadTestRunning: (state, action: PayloadAction<boolean>) => {
      state.isLoadTestRunning = action.payload;
    },
    setOptions: (state, action: PayloadAction<TestOptions | null>) => {
      state.testOptions = action.payload;
    },
    setPerformanceRunning: (state, action: PayloadAction<boolean>) => {
      state.isPerformanceRunning = action.payload;
    },
    setPerformanceTests: (state, action: PayloadAction<TestResult[]>) => {
      state.performanceTests = action.payload;
    },
    setRunningAiTest: (state, action: PayloadAction<{ isRunning: boolean; name: string }>) => {
      if (!action.payload.isRunning) delete state.runningAiTests[action.payload.name];
      else state.runningAiTests[action.payload.name] = action.payload.isRunning;
    },
    setSecurityRunning: (state, action: PayloadAction<boolean>) => {
      state.isSecurityRunning = action.payload;
    },
    setSecurityTests: (state, action: PayloadAction<TestResult[]>) => {
      state.securityTests = action.payload;
    },
    setTimestamp: (state, action: PayloadAction<number | null>) => {
      state.timestamp = action.payload;
    },
    startAllTests: (state) => {
      state.count = 0;
      state.crudTests = [];
      state.currentTest = 0;
      state.dataDrivenTests = [];
      state.isDataDrivenRunning = true;
      state.isPerformanceRunning = true;
      state.isSecurityRunning = true;
      state.performanceTests = [];
      state.securityTests = [];
      state.timestamp = null;
    },
    updateAiTest: (state, action: PayloadAction<{ name: string; result: TestResult }>) => {
      if (!state.aiTests) return;

      const index = state.aiTests.findIndex((test) => test.name === action.payload.name);
      if (index !== -1) state.aiTests[index] = action.payload.result;
    },
    updateAiTestResults: (state, action: PayloadAction<{ name: string; requestId: string; result: TestResult }>) => {
      const results = state.results[action.payload.requestId];
      if (!results || !results.aiTests) return;

      const index = results.aiTests.findIndex((test) => test.name === action.payload.name);
      if (index !== -1) results.aiTests[index] = action.payload.result;
    },
    updateDataDrivenTest: (state, action: PayloadAction<TestResult>) => {
      const index = state.dataDrivenTests.findIndex(
        (test) => test.name === action.payload.name && test.value === action.payload.value,
      );
      if (index !== -1) state.dataDrivenTests[index] = action.payload;
    },
    updateDataDrivenTestResults: (state, action: PayloadAction<{ requestId: string; result: TestResult }>) => {
      const results = state.results[action.payload.requestId];
      if (!results) return;

      const index = results.dataDrivenTests.findIndex(
        (test) => test.name === action.payload.result.name && test.value === action.payload.result.value,
      );
      if (index !== -1) results.dataDrivenTests[index] = action.payload.result;
    },
    updatePerformanceTest: (state, action: PayloadAction<{ name: string; result: TestResult }>) => {
      const index = state.performanceTests.findIndex((test) => test.name === action.payload.name);
      if (index !== -1) state.performanceTests[index] = action.payload.result;
    },
    updatePerformanceTestResults: (
      state,
      action: PayloadAction<{ name: string; requestId: string; result: TestResult }>,
    ) => {
      const results = state.results[action.payload.requestId];
      if (!results) return;

      const index = results.performanceTests.findIndex((test) => test.name === action.payload.name);
      if (index !== -1) results.performanceTests[index] = action.payload.result;
    },
    updateSecurityTest: (state, action: PayloadAction<{ name: string; result: TestResult }>) => {
      const index = state.securityTests.findIndex((test) => test.name === action.payload.name);
      if (index !== -1) state.securityTests[index] = action.payload.result;
    },
    updateSecurityTestResults: (
      state,
      action: PayloadAction<{ name: string; requestId: string; result: TestResult }>,
    ) => {
      const results = state.results[action.payload.requestId];
      if (!results) return;

      const index = results.securityTests.findIndex((test) => test.name === action.payload.name);
      if (index !== -1) results.securityTests[index] = action.payload.result;
    },
  },
});

export const testsActions = testsSlice.actions;
export default testsSlice.reducer;
